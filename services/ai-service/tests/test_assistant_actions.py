"""The assistant's proposal store and the taint guard. DynamoDB is moto.

Since decision 49 no route and no tool uses the store: Togepy proposes and saves nothing. The
store and the guard are kept, so their own behavior is still tested here, directly.
"""

import hashlib
import json
import uuid
from dataclasses import replace
from datetime import UTC, datetime, timedelta

import boto3
import pytest
from assistant_fakes import OWNER
from boto3.dynamodb.conditions import Key
from moto import mock_aws
from test_assistant_graph import Setup, assistant_env  # noqa: F401  (the fixture is autouse)
from test_assistant_taint import request_for

import assistant_graph
from assistant_actions import ActionStore, Conflict, NotFound, params_hash
from assistant_graph import (
    ARGUMENTS,
    PROPOSAL_AFTER_TAINT,
    TAINT_ALLOWED_PROPOSALS,
    _Patient,
    _ToolCall,
)
from config import get_settings

TABLE = "therabrief-assistant-actions"
SESSION = "chat-session-0001"
SUMMARY = "המטופלת מדווחת על שיפור קל בשינה ועל קושי בעבודה."
HOMEWORK = "לרשום יומן שינה."
NOW = datetime(2026, 12, 14, 9, 0, tzinfo=UTC)
PARAMS = {"patient_id": "P1", "text": SUMMARY, "homework": None}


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


def _store(table, now=NOW, **kwargs) -> ActionStore:
    return ActionStore(get_settings(), table, clock=lambda: now, **kwargs)


def _stored(table, store=None, params=None) -> "tuple[ActionStore, object]":
    store = store or _store(table)
    store.propose(OWNER, SESSION, "save_summary", params or PARAMS)
    [row] = table.query(KeyConditionExpression=Key("therapist_id").eq(OWNER))["Items"]
    return store, store.get(OWNER, row["proposal_id"], SESSION)


def _row(table, proposal_id: str) -> dict:
    return table.get_item(Key={"therapist_id": OWNER, "proposal_id": proposal_id})["Item"]


# --- the store ------------------------------------------------------------------------------


def test_a_proposal_is_a_pending_row_with_the_right_key_hash_and_time_to_live(table):
    params = {"patient_id": "P1", "text": SUMMARY, "homework": HOMEWORK}
    _, proposal = _stored(table, params=params)

    row = _row(table, proposal.proposal_id)
    canonical = json.dumps(params, sort_keys=True, separators=(",", ":"), ensure_ascii=False)
    assert uuid.UUID(row["proposal_id"]).version == 4
    assert row["therapist_id"] == OWNER
    assert row["action"] == "save_summary"
    assert row["params"] == params
    assert row["params_hash"] == hashlib.sha256(canonical.encode()).hexdigest()
    assert row["status"] == "pending"
    assert row["session_id"] == SESSION
    assert row["expires_at"] == int(NOW.timestamp()) + 900
    assert row["created_at"] == "2026-12-14T09:00:00Z"
    assert "confirmed_at" not in row


def test_the_hash_does_not_depend_on_key_order_or_spacing():
    assert params_hash({"a": 1, "b": "ב"}) == params_hash({"b": "ב", "a": 1})
    assert params_hash({"a": 1}) != params_hash({"a": 2})


def test_the_store_never_deletes_or_scans():
    source = open(assistant_graph.__file__.replace("assistant_graph", "assistant_actions")).read()
    assert "delete_item" not in source and ".scan(" not in source


def test_a_proposal_of_another_therapist_or_session_is_not_found(table):
    store, proposal = _stored(table)

    with pytest.raises(NotFound):
        store.get("dev-t2", proposal.proposal_id, SESSION)
    with pytest.raises(NotFound):
        store.get(OWNER, proposal.proposal_id, "another-chat-0002")


def test_a_lapsed_pending_row_reads_as_expired(table):
    _, proposal = _stored(table)
    later = _store(table, NOW + timedelta(hours=1))

    assert later.get(OWNER, proposal.proposal_id, SESSION).status == "expired"
    assert _row(table, proposal.proposal_id)["status"] == "pending"


def test_replacing_pending_proposals_leaves_the_others_alone(table):
    store, proposal = _stored(table)
    store.confirm(proposal)
    store.finish(proposal, "executed")

    assert store.replace_pending(OWNER) == 0
    assert _row(table, proposal.proposal_id)["status"] == "executed"


def test_a_second_confirm_is_a_conflict(table):
    store, proposal = _stored(table)
    store.confirm(proposal)

    with pytest.raises(Conflict):
        store.confirm(proposal)


# --- the text is removed at the end ---------------------------------------------------------


def test_the_text_stays_while_pending_and_confirmed(table):
    store, proposal = _stored(table)
    assert _row(table, proposal.proposal_id)["params"]["text"] == SUMMARY
    store.confirm(proposal)
    assert _row(table, proposal.proposal_id)["status"] == "confirmed"
    assert _row(table, proposal.proposal_id)["params"]["text"] == SUMMARY


@pytest.mark.parametrize("status", ["executed", "failed", "unknown"])
def test_the_text_is_removed_on_every_final_status_and_the_metadata_stays(table, status):
    store, proposal = _stored(table)
    keep = {k: v for k, v in _row(table, proposal.proposal_id).items() if k != "params"}
    store.confirm(proposal)
    store.finish(proposal, status)

    after = _row(table, proposal.proposal_id)
    assert after["status"] == status and "params" not in after
    fields = ("params_hash", "session_id", "action", "expires_at", "created_at")
    assert {k: after[k] for k in fields} == {k: keep[k] for k in fields}


def test_a_cancelled_row_loses_its_text_and_cannot_be_confirmed(table):
    store, proposal = _stored(table)
    store.cancel(proposal)

    assert "params" not in _row(table, proposal.proposal_id)
    with pytest.raises(Conflict):
        store.confirm(proposal)


def test_a_replaced_row_loses_its_text(table):
    store, proposal = _stored(table)
    assert store.replace_pending(OWNER) == 1
    item = _row(table, proposal.proposal_id)
    assert item["status"] == "replaced" and "params" not in item


# --- the update's own condition, with no Python check in front of it ------------------------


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


# --- replacing pending proposals follows every page -----------------------------------------


def test_replacing_follows_every_page_of_the_partition(table):
    store = _store(table, page_size=2)
    for _ in range(7):
        store.propose(OWNER, SESSION, "save_summary", PARAMS)
    store.propose("dev-t2", SESSION, "save_summary", {**PARAMS, "patient_id": "P9"})

    assert store.replace_pending(OWNER) == 7  # four pages of two rows
    rows = table.query(KeyConditionExpression=Key("therapist_id").eq(OWNER))["Items"]
    assert {r["status"] for r in rows} == {"replaced"} and not any("params" in r for r in rows)
    [other] = table.query(KeyConditionExpression=Key("therapist_id").eq("dev-t2"))["Items"]
    assert other["status"] == "pending"


def test_the_page_cap_stops_the_loop_and_logs_no_text(table, caplog):
    store = _store(table, page_size=1, max_pages=2)
    for _ in range(5):
        store.propose(OWNER, SESSION, "save_summary", PARAMS)

    with caplog.at_level("WARNING"):
        assert store.replace_pending(OWNER) == 2
    assert "page cap" in caplog.text and SUMMARY not in caplog.text


# --- taint: kept, and no propose_* tool is offered to the model -----------------------------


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
    setup.graph._run_tool(request, _ToolCall("id", "list_patient_sources", _Patient(patient="x")))

    assert request.tainted is True
    result = setup.graph._run_tool(request, _ToolCall("id", "propose_dummy", _Patient(patient="x")))
    assert result == {"refused": PROPOSAL_AFTER_TAINT}
