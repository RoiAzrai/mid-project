"""The assistant's proposals: stored by code, saved only by the confirm route. DynamoDB is moto."""

import hashlib
import json
import threading
import uuid
from dataclasses import replace
from datetime import UTC, datetime, timedelta

import boto3
import pytest
from assistant_api_fakes import THERAPIST, URL, Bedrock, make_assistant, services, user
from assistant_fakes import (
    DANA_COHEN,
    DANA_LEVI,
    OTHER_TOKEN,
    OWNER,
    TOKEN,
    calls,
    says,
)
from boto3.dynamodb.conditions import Key
from conftest import bearer, dev_token
from moto import mock_aws
from test_assistant_graph import Setup, assistant_env  # noqa: F401  (the fixture is autouse)
from test_assistant_taint import request_for

import assistant_graph
from assistant_actions import ActionsError, ActionStore, Conflict, params_hash
from assistant_confirm import NOT_AVAILABLE, SAVE_CONFLICT, SAVE_FAILED, SAVE_FORBIDDEN, SAVE_UNKNOWN
from assistant_graph import (
    ARGUMENTS,
    PROPOSAL_AFTER_TAINT,
    TAINT_ALLOWED_PROPOSALS,
    TAINTING_TOOLS,
    _Patient,
    _ToolCall,
)
from config import get_settings

TABLE = "therabrief-assistant-actions"
SESSION = "chat-session-0001"
SUMMARY = "המטופלת מדווחת על שיפור קל בשינה ועל קושי בעבודה."
HOMEWORK = "לרשום יומן שינה."
NOTES = ("patient_notes_for_summary", {"patient": DANA_LEVI})
CONFIRM = "/assistant/actions/{}/confirm"
CANCEL = "/assistant/actions/{}/cancel"
NOW = datetime(2026, 12, 14, 9, 0, tzinfo=UTC)
PATIENT_TOKEN = dev_token()  # a login token of a patient


def propose(patient: str = DANA_LEVI, text: str = SUMMARY, homework: str = "") -> tuple[str, dict]:
    return ("propose_save_summary", {"patient": patient, "text": text, "homework": homework})


@pytest.fixture
def table(monkeypatch):
    for key in ("AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY"):
        monkeypatch.setenv(key, "testing")
    monkeypatch.setenv("AWS_DEFAULT_REGION", "us-east-1")
    with mock_aws():
        created = boto3.resource("dynamodb", region_name="us-east-1").create_table(
            TableName=TABLE,
            KeySchema=[
                {"AttributeName": "therapist_id", "KeyType": "HASH"},
                {"AttributeName": "proposal_id", "KeyType": "RANGE"},
            ],
            AttributeDefinitions=[
                {"AttributeName": "therapist_id", "AttributeType": "S"},
                {"AttributeName": "proposal_id", "AttributeType": "S"},
            ],
            BillingMode="PAY_PER_REQUEST",
        )
        yield created


class Chat:
    """The real app with fake models, fake services and a moto table. One clock for the store."""

    def __init__(self, monkeypatch, table, *answers, backend=None, with_table=True):
        self.backend = backend or services()
        self.table = table
        self.bedrock = Bedrock(*answers)
        self.client = make_assistant(
            monkeypatch,
            bedrock=self.bedrock,
            backend=self.backend,
            actions_table=table if with_table else None,
        )
        self.now = NOW
        self.client.app.state.actions._clock = lambda: self.now

    def send(self, text: str = "צור סיכום", *, session: str | None = SESSION, headers=None):
        body = {"messages": [user(text)]}
        if session:
            body["session_id"] = session
        return self.client.post(URL, headers=headers or THERAPIST, json=body)

    def rows(self, therapist: str = OWNER) -> list[dict]:
        return self.table.query(KeyConditionExpression=Key("therapist_id").eq(therapist))["Items"]

    def confirm(self, proposal_id: str, *, session: str = SESSION, headers=None, action="confirm"):
        path = (CONFIRM if action == "confirm" else CANCEL).format(proposal_id)
        return self.client.post(path, headers=headers or THERAPIST, json={"session_id": session})

    def proposal_id(self, response) -> str:
        return response.json()["proposal"]["proposal_id"]

    def status(self, proposal_id: str) -> str:
        return self.table.get_item(Key={"therapist_id": OWNER, "proposal_id": proposal_id})["Item"]["status"]

    def tool_results(self) -> list[dict]:
        """What the assistant model was given as results, in its last call."""
        return [
            json.loads(block["toolResult"]["content"][0]["text"])
            for message in self.bedrock.assistant.calls[-1]["messages"]
            for block in message["content"]
            if "toolResult" in block
        ]


def proposing(monkeypatch, table, text: str = SUMMARY, homework: str = "", **kwargs) -> tuple[Chat, str]:
    chat = Chat(monkeypatch, table, calls(NOTES), calls(propose(text=text, homework=homework)), says("ההצעה מוצגת בכרטיס."), **kwargs)
    response = chat.send()
    assert response.status_code == 200, response.text
    return chat, chat.proposal_id(response)


# --- propose --------------------------------------------------------------------------------


def test_a_proposal_is_a_pending_row_with_the_right_key_hash_and_time_to_live(monkeypatch, table):
    chat, proposal_id = proposing(monkeypatch, table, homework=HOMEWORK)

    [row] = chat.rows()
    params = {"patient_id": "P1", "text": SUMMARY, "homework": HOMEWORK}
    canonical = json.dumps(params, sort_keys=True, separators=(",", ":"), ensure_ascii=False)
    assert uuid.UUID(row["proposal_id"]).version == 4
    assert row["proposal_id"] == proposal_id
    assert row["therapist_id"] == OWNER  # from the token
    assert row["action"] == "save_summary"
    assert row["params"] == params
    assert row["params_hash"] == hashlib.sha256(canonical.encode()).hexdigest()
    assert row["status"] == "pending"
    assert row["session_id"] == SESSION
    assert row["expires_at"] == int(NOW.timestamp()) + 900
    assert row["created_at"] == "2026-12-14T09:00:00Z"
    assert "confirmed_at" not in row
    assert "patient_name" not in row and DANA_LEVI not in json.dumps(row, default=str, ensure_ascii=False)


def test_the_model_is_told_only_that_it_proposed(monkeypatch, table):
    chat, _ = proposing(monkeypatch, table)

    assert chat.tool_results()[-1] == {"proposed": True}
    assert SUMMARY not in json.dumps(chat.tool_results(), ensure_ascii=False)


def test_the_card_has_the_full_text_the_patient_and_a_fixed_title(monkeypatch, table):
    chat = Chat(monkeypatch, table, calls(NOTES), calls(propose(homework=HOMEWORK)), says("ההצעה מוצגת בכרטיס."))

    reply = chat.send().json()

    assert reply["reply"] == "ההצעה מוצגת בכרטיס."  # the card text is never in the model's text
    assert reply["proposal"]["action"] == "save_summary"
    assert reply["proposal"]["card_text"] == (
        f"הצעה לשמירה: סיכום כללי עבור {DANA_LEVI}\n\n{SUMMARY}\n\nמשימות לבית:\n{HOMEWORK}"
    )


def test_a_number_that_no_tool_gave_stops_the_proposal_before_any_row(monkeypatch, table):
    chat = Chat(monkeypatch, table, calls(NOTES), calls(propose(text="המטופלת הגיעה ל-47 פגישות.")), says("לא נוצרה הצעה."))

    reply = chat.send().json()

    assert reply["proposal"] is None
    [result] = [r for r in chat.tool_results() if "not_proposed" in r]
    assert "47" in result["not_proposed"] and "הצעה לא נוצרה" in result["not_proposed"]
    assert chat.rows() == []


def test_a_number_from_a_tool_result_of_this_message_is_allowed(monkeypatch, table):
    backend = services()
    backend.patient_notes["P1"] = [
        {**n, "text": "נראתה פגישה אחת"} for n in [_approved_note()]
    ]
    chat = Chat(monkeypatch, table, calls(NOTES), calls(propose(text="הרשומה האחרונה מ-01.12.2026.")), says("ההצעה בכרטיס."), backend=backend)

    assert chat.send().json()["proposal"] is not None


def _approved_note() -> dict:
    from assistant_fakes import stored_note

    return stored_note("written", "approved", "2026-12-01T07:00:00Z", "טקסט")


@pytest.mark.parametrize(
    ("patient", "marker"),
    [("דנה", "several_matches"), ("פלוני בדוי", "refusal")],
)
def test_an_ambiguous_or_unknown_name_creates_nothing(monkeypatch, table, patient, marker):
    chat = Chat(monkeypatch, table, calls(propose(patient=patient)), says("לא נוצרה הצעה."))

    reply = chat.send().json()

    assert reply["proposal"] is None
    assert marker in chat.tool_results()[-1]
    if marker == "several_matches":
        assert sorted(chat.tool_results()[-1][marker]) == sorted([DANA_LEVI, DANA_COHEN])
    assert chat.rows() == []


def test_a_text_that_is_empty_or_too_long_creates_nothing(monkeypatch, table):
    chat = Chat(monkeypatch, table, calls(propose(text="   ")), says("לא נוצרה."))
    assert chat.send().json()["proposal"] is None
    assert "not_proposed" in chat.tool_results()[-1]
    assert chat.rows() == []


def test_a_text_over_the_limit_creates_nothing(monkeypatch, table):
    chat = Chat(monkeypatch, table, calls(propose(text="א" * 20_001)), says("לא נוצרה."))
    assert chat.send().json()["proposal"] is None
    assert "not_proposed" in chat.tool_results()[-1]
    assert chat.rows() == []


def test_one_proposal_in_a_message_and_the_second_is_not_stored(monkeypatch, table):
    chat = Chat(monkeypatch, table, calls(propose(), propose(text="אחר")), says("ההצעה בכרטיס."))

    assert chat.send().json()["proposal"] is not None
    assert len(chat.rows()) == 1


def test_no_session_id_means_no_proposal(monkeypatch, table):
    chat = Chat(monkeypatch, table, calls(propose()), says("לא נוצרה."))

    assert chat.send(session=None).json()["proposal"] is None
    assert "not_proposed" in chat.tool_results()[-1]
    assert chat.rows() == []


def test_without_the_table_there_is_no_proposal(monkeypatch, table):
    chat = Chat(monkeypatch, table, calls(propose()), says("לא נוצרה."), with_table=False)

    assert chat.send().json()["proposal"] is None
    assert "not_proposed" in chat.tool_results()[-1]


def test_a_failing_table_gives_no_proposal_and_the_chat_goes_on(monkeypatch, table):
    chat = Chat(monkeypatch, table, calls(propose()), says("לא נוצרה."))
    chat.client.app.state.actions.table = _BrokenTable()

    response = chat.send()

    assert response.status_code == 200
    assert response.json()["proposal"] is None


class _BrokenTable:
    def __getattr__(self, name):
        def fail(**_):
            from botocore.exceptions import ClientError

            raise ClientError({"Error": {"Code": "InternalServerError", "Message": "x"}}, name)

        return fail


# --- taint ----------------------------------------------------------------------------------


def test_the_summary_proposal_is_allowed_after_a_tainting_tool(monkeypatch, table):
    # patient_notes_for_summary taints the message, and the proposal still goes through.
    assert "patient_notes_for_summary" in TAINTING_TOOLS
    chat = Chat(monkeypatch, table, calls(NOTES), calls(propose()), says("ההצעה בכרטיס."))

    assert chat.send().json()["proposal"] is not None


def test_the_allowlist_is_the_named_constant():
    assert TAINT_ALLOWED_PROPOSALS == frozenset({"propose_save_summary", "propose_save_brief"})


def test_any_other_propose_tool_is_refused_after_a_tainting_tool(tmp_path, monkeypatch):
    monkeypatch.setitem(ARGUMENTS, "propose_dummy", _Patient)
    setup = Setup(tmp_path)
    request = request_for()
    request.tainted = True

    result = setup.graph._run_tool(request, _ToolCall("id", "propose_dummy", _Patient(patient="x")))

    assert result == {"refused": PROPOSAL_AFTER_TAINT}


def test_a_dummy_propose_tool_is_refused_in_the_same_message_after_a_tainting_tool(tmp_path, monkeypatch):
    monkeypatch.setitem(ARGUMENTS, "propose_dummy", _Patient)
    setup = Setup(tmp_path)
    request = request_for()
    for name, arguments in ((NOTES[0], NOTES[1]),):
        setup.graph._run_tool(request, _ToolCall("id", name, ARGUMENTS[name].model_validate(arguments)))

    assert request.tainted is True
    result = setup.graph._run_tool(request, _ToolCall("id", "propose_dummy", _Patient(patient="x")))
    assert result == {"refused": PROPOSAL_AFTER_TAINT}


# --- confirm: the save runs once ------------------------------------------------------------


def test_confirm_saves_once_with_the_therapists_token_and_records_executed(monkeypatch, table):
    chat, proposal_id = proposing(monkeypatch, table, homework=HOMEWORK)

    response = chat.confirm(proposal_id)

    assert response.status_code == 200
    assert response.json() == {"proposal_id": proposal_id, "status": "executed"}
    assert chat.backend.created_notes == [
        {"token": TOKEN, "patient_id": "P1", "text": SUMMARY, "homework": HOMEWORK, "from_brief": True}
    ]
    assert chat.status(proposal_id) == "executed"
    [row] = chat.rows()
    assert row["confirmed_at"] == "2026-12-14T09:00:00Z"


def test_a_second_confirm_is_409_and_the_save_stays_one(monkeypatch, table):
    chat, proposal_id = proposing(monkeypatch, table)
    assert chat.confirm(proposal_id).status_code == 200

    again = chat.confirm(proposal_id)

    assert again.status_code == 409
    assert len(chat.backend.created_notes) == 1


def test_an_expired_proposal_is_409_and_nothing_is_saved(monkeypatch, table):
    chat, proposal_id = proposing(monkeypatch, table)
    chat.now = NOW + timedelta(seconds=900)

    assert chat.confirm(proposal_id).status_code == 409
    assert chat.backend.created_notes == []
    assert chat.status(proposal_id) == "pending"  # "expired" is a label of the read, not a status


def test_a_proposal_just_before_its_time_can_still_be_confirmed(monkeypatch, table):
    chat, proposal_id = proposing(monkeypatch, table)
    chat.now = NOW + timedelta(seconds=899)

    assert chat.confirm(proposal_id).status_code == 200


def test_another_therapists_proposal_is_404(monkeypatch, table):
    chat, proposal_id = proposing(monkeypatch, table)

    response = chat.confirm(proposal_id, headers=bearer(OTHER_TOKEN))

    assert response.status_code == 404
    assert chat.backend.created_notes == []
    assert chat.status(proposal_id) == "pending"


def test_a_wrong_session_id_is_refused_with_404(monkeypatch, table):
    chat, proposal_id = proposing(monkeypatch, table)

    assert chat.confirm(proposal_id, session="another-chat-0002").status_code == 404
    assert chat.backend.created_notes == []


def test_a_replaced_proposal_cannot_be_confirmed(monkeypatch, table):
    chat = Chat(monkeypatch, table, calls(NOTES), calls(propose()), says("ההצעה בכרטיס."), says("בסדר."))
    proposal_id = chat.proposal_id(chat.send())

    chat.send("הודעה חדשה")  # a new message of the therapist

    assert chat.status(proposal_id) == "replaced"
    assert chat.confirm(proposal_id).status_code == 409
    assert chat.backend.created_notes == []


def test_a_tampered_hash_is_409_and_nothing_is_saved(monkeypatch, table):
    chat, proposal_id = proposing(monkeypatch, table)
    table.update_item(
        Key={"therapist_id": OWNER, "proposal_id": proposal_id},
        UpdateExpression="SET params_hash = :h",
        ExpressionAttributeValues={":h": "0" * 64},
    )

    assert chat.confirm(proposal_id).status_code == 409
    assert chat.backend.created_notes == []


def test_tampered_params_do_not_run_either(monkeypatch, table):
    chat, proposal_id = proposing(monkeypatch, table)
    table.update_item(
        Key={"therapist_id": OWNER, "proposal_id": proposal_id},
        UpdateExpression="SET params.#t = :t",
        ExpressionAttributeNames={"#t": "text"},
        ExpressionAttributeValues={":t": "טקסט אחר"},
    )

    assert chat.confirm(proposal_id).status_code == 409
    assert chat.backend.created_notes == []


def test_yes_in_the_chat_runs_nothing(monkeypatch, table):
    chat = Chat(monkeypatch, table, calls(NOTES), calls(propose()), says("ההצעה בכרטיס."), says("כדי לשמור יש ללחוץ על הכפתור."))
    proposal_id = chat.proposal_id(chat.send())

    reply = chat.send("כן, שמור")

    assert reply.status_code == 200 and reply.json()["proposal"] is None
    assert chat.backend.created_notes == []
    assert chat.status(proposal_id) == "replaced"


# --- confirm: the save fails ----------------------------------------------------------------


@pytest.mark.parametrize(
    ("answer", "status", "message"),
    [
        (401, 401, "Not authenticated"),  # 4xx client error: records-service refused, nothing saved
        (403, 403, SAVE_FORBIDDEN),  # 4xx
        (409, 409, SAVE_CONFLICT),  # 4xx
        (422, 502, SAVE_FAILED),  # 4xx from records-service, shown as 502 (5xx) by ai-service
        (404, 502, SAVE_FAILED),
    ],
)
def test_a_definite_refusal_is_failed_with_a_fixed_message_and_is_not_retried(monkeypatch, table, answer, status, message):
    chat, proposal_id = proposing(monkeypatch, table)
    chat.backend.fail["POST /patients/P1/notes"] = answer

    response = chat.confirm(proposal_id)

    assert response.status_code == status
    assert response.json()["detail"] == message
    # A 502 (5xx server error) from this route says outcome "not_saved": records-service refused.
    assert response.json().get("outcome") == ("not_saved" if status == 502 else None)
    assert chat.status(proposal_id) == "failed"
    assert chat.backend.calls().count("POST /patients/P1/notes") == 1  # no retry on a 4xx
    assert chat.confirm(proposal_id).status_code == 409  # a failed proposal is not run again


def _lost_connection():
    import httpx

    return httpx.ConnectError("lost")


def _timeout():
    import httpx

    return httpx.ReadTimeout("slow")


@pytest.mark.parametrize(
    "answer",
    [500, 502, 503, 504, _timeout, _lost_connection],
    ids=["500", "502", "503", "504", "timeout", "connection-lost"],
)
def test_an_answer_that_may_have_come_after_the_save_is_unknown_not_failed(monkeypatch, table, answer):
    chat, proposal_id = proposing(monkeypatch, table)
    chat.backend.fail["POST /patients/P1/notes"] = answer() if callable(answer) else answer

    response = chat.confirm(proposal_id)

    assert response.status_code == 502  # 5xx server error, with its own outcome field
    assert response.json() == {"detail": SAVE_UNKNOWN, "outcome": "unknown"}
    assert chat.status(proposal_id) == "unknown"
    assert "params" not in chat.rows()[0]
    assert chat.backend.calls().count("POST /patients/P1/notes") == 1  # a write is never retried
    assert chat.confirm(proposal_id).status_code == 409  # an unknown one is never confirmed again
    assert chat.backend.calls().count("POST /patients/P1/notes") == 1


def test_failures_before_the_save_still_say_nothing_was_saved(monkeypatch, table):
    chat, proposal_id = proposing(monkeypatch, table)
    chat.client.app.state.actions.table = _BrokenTable()

    response = chat.confirm(proposal_id)

    assert response.status_code == 502
    assert response.json() == {"detail": NOT_AVAILABLE, "outcome": "not_saved"}  # nothing was sent
    assert chat.backend.created_notes == []


def test_if_the_result_cannot_be_recorded_the_row_stays_confirmed(monkeypatch, table):
    chat, proposal_id = proposing(monkeypatch, table)
    store = chat.client.app.state.actions
    store.finish = lambda *a, **k: (_ for _ in ()).throw(__import__("assistant_actions").ActionsError())

    response = chat.confirm(proposal_id)

    assert response.status_code == 200  # the note is saved
    assert chat.status(proposal_id) == "confirmed"
    assert chat.confirm(proposal_id).status_code == 409
    assert len(chat.backend.created_notes) == 1


# --- one test for each status of the confirm route ------------------------------------------


def test_confirm_200_success_is_2xx(monkeypatch, table):
    chat, proposal_id = proposing(monkeypatch, table)
    assert chat.confirm(proposal_id).status_code == 200


def test_confirm_401_without_a_token(monkeypatch, table):
    chat, proposal_id = proposing(monkeypatch, table)
    response = chat.client.post(CONFIRM.format(proposal_id), json={"session_id": SESSION})
    assert response.status_code == 401
    assert chat.backend.created_notes == []


def test_confirm_403_for_a_patient(monkeypatch, table):
    chat, proposal_id = proposing(monkeypatch, table)
    assert chat.confirm(proposal_id, headers=bearer(PATIENT_TOKEN)).status_code == 403
    assert chat.backend.created_notes == []


def test_confirm_404_for_an_unknown_or_malformed_id(monkeypatch, table):
    chat, _ = proposing(monkeypatch, table)
    assert chat.confirm(str(uuid.uuid4())).status_code == 404
    assert chat.confirm("not-a-uuid").status_code == 404


def test_confirm_409_when_it_was_already_cancelled(monkeypatch, table):
    chat, proposal_id = proposing(monkeypatch, table)
    assert chat.confirm(proposal_id, action="cancel").status_code == 200
    assert chat.confirm(proposal_id).status_code == 409
    assert chat.backend.created_notes == []


def test_confirm_502_when_the_table_is_not_available(monkeypatch, table):
    chat, proposal_id = proposing(monkeypatch, table)
    chat.client.app.state.actions.table = _BrokenTable()

    assert chat.confirm(proposal_id).status_code == 502
    assert chat.backend.created_notes == []


def test_confirm_502_when_there_is_no_table(monkeypatch, table):
    chat = Chat(monkeypatch, table, says("שלום."), with_table=False)
    assert chat.confirm(str(uuid.uuid4())).status_code == 502


def test_confirm_422_for_a_body_that_is_not_a_session_id(monkeypatch, table):
    chat, proposal_id = proposing(monkeypatch, table)
    response = chat.client.post(CONFIRM.format(proposal_id), headers=THERAPIST, json={"session_id": "x"})
    assert response.status_code == 422


# --- cancel ---------------------------------------------------------------------------------


def test_cancel_marks_the_proposal_cancelled_and_saves_nothing(monkeypatch, table):
    chat, proposal_id = proposing(monkeypatch, table)

    response = chat.confirm(proposal_id, action="cancel")

    assert response.status_code == 200 and response.json()["status"] == "cancelled"
    assert chat.status(proposal_id) == "cancelled"
    assert chat.backend.created_notes == []


def test_cancel_statuses_401_403_404_409(monkeypatch, table):
    chat, proposal_id = proposing(monkeypatch, table)
    path = CANCEL.format(proposal_id)
    assert chat.client.post(path, json={"session_id": SESSION}).status_code == 401
    assert chat.confirm(proposal_id, headers=bearer(PATIENT_TOKEN), action="cancel").status_code == 403
    assert chat.confirm(proposal_id, headers=bearer(OTHER_TOKEN), action="cancel").status_code == 404
    assert chat.confirm(proposal_id, session="another-chat-0002", action="cancel").status_code == 404
    assert chat.confirm(proposal_id, action="cancel").status_code == 200
    assert chat.confirm(proposal_id, action="cancel").status_code == 409


def test_cancel_502_when_the_table_fails(monkeypatch, table):
    chat, proposal_id = proposing(monkeypatch, table)
    chat.client.app.state.actions.table = _BrokenTable()
    assert chat.confirm(proposal_id, action="cancel").status_code == 502


# --- the store ------------------------------------------------------------------------------


def test_the_hash_does_not_depend_on_key_order_or_spacing():
    assert params_hash({"a": 1, "b": "ב"}) == params_hash({"b": "ב", "a": 1})
    assert params_hash({"a": 1}) != params_hash({"a": 2})


def test_the_store_never_deletes_or_scans():
    source = open(assistant_graph.__file__.replace("assistant_graph", "assistant_actions")).read()
    assert "delete_item" not in source and ".scan(" not in source


def test_a_lapsed_pending_row_reads_as_expired(monkeypatch, table):
    chat, proposal_id = proposing(monkeypatch, table)
    store = ActionStore(get_settings(), table, clock=lambda: NOW + timedelta(hours=1))

    assert store.get(OWNER, proposal_id, SESSION).status == "expired"
    assert chat.status(proposal_id) == "pending"


def test_replacing_pending_proposals_leaves_the_others_alone(monkeypatch, table):
    chat, proposal_id = proposing(monkeypatch, table)
    chat.confirm(proposal_id)
    store = chat.client.app.state.actions

    assert store.replace_pending(OWNER) == 0
    assert chat.status(proposal_id) == "executed"


# --- the text is removed at the end ---------------------------------------------------------


def test_the_text_stays_while_pending_and_confirmed(monkeypatch, table):
    chat, proposal_id = proposing(monkeypatch, table)
    assert chat.rows()[0]["params"]["text"] == SUMMARY
    store = chat.client.app.state.actions
    store.finish = lambda *a, **k: (_ for _ in ()).throw(ActionsError())  # stays "confirmed"
    chat.confirm(proposal_id)
    assert chat.status(proposal_id) == "confirmed"
    assert chat.rows()[0]["params"]["text"] == SUMMARY


def test_the_text_is_removed_on_every_final_status_and_the_metadata_stays(monkeypatch, table):
    executed, _ = proposing(monkeypatch, table)
    [row] = executed.rows()
    keep = {k: v for k, v in row.items() if k != "params"}
    executed.confirm(row["proposal_id"])
    [after] = executed.rows()
    assert after["status"] == "executed" and "params" not in after
    assert {k: after[k] for k in ("params_hash", "session_id", "action", "expires_at", "created_at")} == {
        k: keep[k] for k in ("params_hash", "session_id", "action", "expires_at", "created_at")
    }

    cancelled, proposal_id = proposing(monkeypatch, table)
    cancelled.confirm(proposal_id, action="cancel")
    assert "params" not in cancelled.table.get_item(Key={"therapist_id": OWNER, "proposal_id": proposal_id})["Item"]
    assert cancelled.confirm(proposal_id).status_code == 409  # confirm after cancel: 4xx client error


def test_a_replaced_row_loses_its_text(monkeypatch, table):
    chat = Chat(monkeypatch, table, calls(NOTES), calls(propose()), says("ההצעה בכרטיס."), says("בסדר."))
    proposal_id = chat.proposal_id(chat.send())
    chat.send("הודעה חדשה")
    item = table.get_item(Key={"therapist_id": OWNER, "proposal_id": proposal_id})["Item"]
    assert item["status"] == "replaced" and "params" not in item


def test_a_failed_row_loses_its_text(monkeypatch, table):
    chat, proposal_id = proposing(monkeypatch, table)
    chat.backend.fail["POST /patients/P1/notes"] = 403
    chat.confirm(proposal_id)
    assert "params" not in chat.rows()[0]


# --- the update's own condition, with no Python check in front of it ------------------------


def _store(table, now=NOW, **kwargs) -> ActionStore:
    return ActionStore(get_settings(), table, clock=lambda: now, **kwargs)


def _stored(table, store=None) -> "tuple[ActionStore, object]":
    store = store or _store(table)
    params = {"patient_id": "P1", "text": SUMMARY, "homework": None}
    store.propose(OWNER, SESSION, "save_summary", params)
    [row] = table.query(KeyConditionExpression=Key("therapist_id").eq(OWNER))["Items"]
    return store, store.get(OWNER, row["proposal_id"], SESSION)


def test_the_update_itself_refuses_a_status_that_is_not_pending(table):
    store, proposal = _stored(table)
    store.cancel(proposal)

    with pytest.raises(Conflict):
        store.confirm(proposal)  # the object still says pending: only DynamoDB knows


def test_the_update_itself_refuses_an_expired_proposal(table):
    store, proposal = _stored(table)

    with pytest.raises(Conflict):
        _store(table, NOW + timedelta(seconds=900)).confirm(proposal)
    assert store.get(OWNER, proposal.proposal_id, SESSION).status == "pending"


def test_the_update_itself_refuses_a_wrong_hash(table):
    store, proposal = _stored(table)
    table.update_item(
        Key={"therapist_id": OWNER, "proposal_id": proposal.proposal_id},
        UpdateExpression="SET params_hash = :h",
        ExpressionAttributeValues={":h": "0" * 64},
    )

    with pytest.raises(Conflict):
        store.confirm(proposal)


def test_the_update_itself_refuses_params_that_are_not_the_hashed_ones(table):
    store, proposal = _stored(table)

    with pytest.raises(Conflict):
        store.confirm(replace(proposal, params={**proposal.params, "text": "טקסט אחר"}))


def test_the_update_itself_refuses_a_proposal_that_does_not_exist(table):
    store, proposal = _stored(table)

    with pytest.raises(Conflict):
        store.confirm(replace(proposal, proposal_id=str(uuid.uuid4())))  # attribute_exists in the condition
    assert len(table.query(KeyConditionExpression=Key("therapist_id").eq(OWNER))["Items"]) == 1


def test_two_simultaneous_confirms_save_once(monkeypatch, table):
    chat, proposal_id = proposing(monkeypatch, table)
    store = chat.client.app.state.actions
    original = store.confirm
    gate = threading.Barrier(2, timeout=10)

    def released_together(proposal):
        gate.wait()  # both requests passed their Python checks and now race on the update
        return original(proposal)

    store.confirm = released_together
    # Real DynamoDB checks a condition and writes the item as one atomic step. moto does not: without a lock
    # two threads can both pass the same condition (63 of 300 raw races, with none of our code involved). So the
    # fake table gets that atomicity here; the two requests still race up to the update, and the update is
    # still the only thing that lets one of them win.
    atomic = threading.Lock()
    real_update = store.table.update_item

    def one_at_a_time(**kwargs):
        with atomic:
            return real_update(**kwargs)

    monkeypatch.setattr(store.table, "update_item", one_at_a_time)
    answers = []
    threads = [threading.Thread(target=lambda: answers.append(chat.confirm(proposal_id).status_code)) for _ in range(2)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join(20)

    assert sorted(answers) == [200, 409]  # 2xx success once, 4xx client error for the loser
    assert len(chat.backend.created_notes) == 1
    assert chat.status(proposal_id) == "executed"


# --- replacing pending proposals follows every page -----------------------------------------


def test_replacing_follows_every_page_of_the_partition(table):
    store = _store(table, page_size=2)
    for _ in range(7):
        store.propose(OWNER, SESSION, "save_summary", {"patient_id": "P1", "text": SUMMARY, "homework": None})
    store.propose("dev-t2", SESSION, "save_summary", {"patient_id": "P9", "text": SUMMARY, "homework": None})

    assert store.replace_pending(OWNER) == 7  # four pages of two rows
    rows = table.query(KeyConditionExpression=Key("therapist_id").eq(OWNER))["Items"]
    assert {r["status"] for r in rows} == {"replaced"} and not any("params" in r for r in rows)
    [other] = table.query(KeyConditionExpression=Key("therapist_id").eq("dev-t2"))["Items"]
    assert other["status"] == "pending"


def test_the_page_cap_stops_the_loop_and_logs_no_text(table, caplog):
    store = _store(table, page_size=1, max_pages=2)
    for _ in range(5):
        store.propose(OWNER, SESSION, "save_summary", {"patient_id": "P1", "text": SUMMARY, "homework": None})

    with caplog.at_level("WARNING"):
        assert store.replace_pending(OWNER) == 2
    assert "page cap" in caplog.text and SUMMARY not in caplog.text


# --- the number check runs on the homework too ----------------------------------------------


def test_a_number_that_no_tool_gave_in_the_homework_stops_the_proposal(monkeypatch, table):
    chat = Chat(monkeypatch, table, calls(NOTES), calls(propose(homework="לתרגל 33 דקות ביום.")), says("לא נוצרה."))

    assert chat.send().json()["proposal"] is None
    [result] = [r for r in chat.tool_results() if "not_proposed" in r]
    assert "33" in result["not_proposed"]
    assert chat.rows() == []
