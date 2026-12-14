"""POST /assistant/messages: who may call it, its limits, its status codes and what never leaks."""

import json
import logging
import threading

import httpx
import pytest
from assistant_api_fakes import (
    THERAPIST,
    URL,
    Bedrock,
    assistant,
    make_assistant,
    services,
    user,
)
from assistant_fakes import (
    DANA_LEVI,
    NOAM,
    OTHER_TOKEN,
    TODAY,
    TOKEN,
    YOAV,
    brief_of,
    calls,
    model_response,
    handbook,
    says,
)
from botocore.exceptions import ClientError, ReadTimeoutError
from conftest import bearer, cognito_token, dev_token
from fastapi.testclient import TestClient

from main import create_app
from schemas import AssistantReply

FAILED = {"detail": "Assistant failed"}
INVALID = {"detail": "Invalid request"}
NOT_AUTHENTICATED = {"detail": "Not authenticated"}
FORBIDDEN = {"detail": "Forbidden"}
# Marked strings, so a test can tell whether they reached a log or an error.
MESSAGE_MARKER = "הודעהסודית"
ANSWER_MARKER = "תשובהסודית"


def post(monkeypatch, *, bedrock=None, backend=None, headers=None, body=None, **env):
    bedrock = bedrock or Bedrock(says(ANSWER_MARKER))
    with make_assistant(monkeypatch, bedrock=bedrock, backend=backend, **env) as client:
        return client.post(
            URL,
            headers=THERAPIST if headers is None else headers,
            json={"messages": [user(MESSAGE_MARKER)]} if body is None else body,
        )


def untouched(bedrock, backend) -> bool:
    return not (bedrock.assistant.calls or bedrock.calls or backend.requests)


# --- 200 ------------------------------------------------------------------------------------


def test_the_therapist_gets_the_assistants_reply(monkeypatch):
    bedrock = Bedrock(says(ANSWER_MARKER))

    response = post(monkeypatch, bedrock=bedrock)

    assert response.status_code == 200
    assert response.json() == {
        "reply": ANSWER_MARKER,
        "patient_id": None,
        "brief": None,
        "handbook_sources": [],
        "patients": [],
        "proposal": None,
        "missing_summaries": [],
    }
    assert bedrock.assistant.calls[0]["messages"] == [
        {"role": "user", "content": [{"text": MESSAGE_MARKER}]}
    ]


def test_a_brief_comes_back_with_its_patient(monkeypatch):
    backend = services()
    bedrock = Bedrock(calls(brief_of("P1")), says("התקציר מוצג."))

    response = post(monkeypatch, bedrock=bedrock, backend=backend)

    reply = AssistantReply.model_validate(response.json())
    assert reply.patient_id == "P1"
    assert reply.reply.startswith(f"לגבי {DANA_LEVI}")
    assert [reply.brief.model_dump()] == backend.saved


def test_the_handbook_sources_of_a_search_are_returned(monkeypatch):
    bedrock = Bedrock(calls(handbook("הכנה לפגישה")), says("נמצא בנוהלי המרפאה."))

    response = post(monkeypatch, bedrock=bedrock)

    sources = response.json()["handbook_sources"]
    assert sources and set(sources[0]) == {"doc_id", "title", "section", "version"}


def test_the_callers_token_goes_to_the_services_and_never_to_the_model(monkeypatch):
    backend = services()
    bedrock = Bedrock(calls(TODAY, brief_of("P1")), says("מוצג."))

    assert post(monkeypatch, bedrock=bedrock, backend=backend).status_code == 200

    assert backend.requests
    assert {r.headers["authorization"] for r in backend.requests} == {f"Bearer {TOKEN}"}
    to_the_model = json.dumps([bedrock.assistant.calls, bedrock.calls], ensure_ascii=False)
    assert TOKEN not in to_the_model
    assert TOKEN.split(".")[1] not in to_the_model


def test_identity_comes_from_the_token_so_another_therapist_sees_their_own(monkeypatch):
    backend = services()
    bedrock = Bedrock(calls(brief_of("P1")), says("לא נמצא."))

    response = post(monkeypatch, bedrock=bedrock, backend=backend, headers=bearer(OTHER_TOKEN))

    assert response.status_code == 200
    assert response.json()["patient_id"] is None
    assert backend.saved == []
    told = json.dumps(bedrock.assistant.calls[-1]["messages"][-1], ensure_ascii=False)
    assert DANA_LEVI not in told


@pytest.mark.parametrize("field", ["therapist_id", "patient_id", "token"])
@pytest.mark.parametrize("where", ["request", "message"])
def test_an_identity_in_the_body_is_422(monkeypatch, field, where):
    backend, bedrock = services(), Bedrock(says("לא אמור לקרות"))
    message = user()
    body = {"messages": [message]}
    (body if where == "request" else message)[field] = "dev-t2"

    response = post(monkeypatch, bedrock=bedrock, backend=backend, body=body)

    assert response.status_code == 422
    assert response.json() == INVALID
    assert untouched(bedrock, backend)


# --- 401, 403 and 503 -------------------------------------------------------------------------


@pytest.mark.parametrize("headers", [{}, bearer("not-a-token"), {"X-Service-Secret": "x"}])
@pytest.mark.parametrize("body", [{"messages": [user()]}, {"messages": []}], ids=["good", "bad"])
def test_assistant_without_a_valid_token_is_401(monkeypatch, headers, body):
    backend, bedrock = services(), Bedrock(says("לא אמור לקרות"))

    response = post(monkeypatch, bedrock=bedrock, backend=backend, headers=headers, body=body)

    assert response.status_code == 401
    assert response.json() == NOT_AUTHENTICATED
    assert untouched(bedrock, backend)


@pytest.mark.parametrize("body", [{"messages": [user()]}, {"messages": []}], ids=["good", "bad"])
def test_assistant_rejects_patient_token(monkeypatch, body):
    backend, bedrock = services(), Bedrock(says("לא אמור לקרות"))

    response = post(
        monkeypatch, bedrock=bedrock, backend=backend, headers=bearer(dev_token()), body=body
    )

    assert response.status_code == 403
    assert response.json() == FORBIDDEN
    assert untouched(bedrock, backend)


def test_assistant_without_the_signing_keys_is_503(cognito_env, fake_jwks, rsa_key, monkeypatch):
    fake_jwks.jwks = None
    token = cognito_token(rsa_key, **{"cognito:groups": ["therapist"]})
    # Not make_assistant: it would put dev settings over the cognito ones.
    with TestClient(create_app()) as client:
        response = client.post(URL, headers=bearer(token), json={"messages": [user()]})

    assert response.status_code == 503


@pytest.mark.parametrize(
    "call,answer",
    [
        ("GET /slots", calls(TODAY)),
        ("GET /patients", calls(TODAY)),
        ("GET /patients", calls(brief_of("P1"))),
    ],
)
@pytest.mark.parametrize("status,body", [(401, NOT_AUTHENTICATED), (403, FORBIDDEN)])
def test_401_and_403_from_the_services_are_passed_on(monkeypatch, call, answer, status, body):
    backend = services()
    backend.fail[call] = status

    response = post(monkeypatch, bedrock=Bedrock(answer, says("לא")), backend=backend)

    assert response.status_code == status
    assert response.json() == body
    assert backend.calls().count(call) == 1  # a 4xx is never retried
    if status == 401:
        assert response.headers["www-authenticate"] == "Bearer"


# --- 422: the limits ------------------------------------------------------------------------


@pytest.mark.parametrize(
    "messages",
    [
        [user()],
        [user("א")],
        [user("א" * 2000)],
        [user(), assistant()] * 5 + [user(), user()],  # 12
        [assistant(), user()],
    ],
    ids=["one", "one-char", "2000-chars", "12-messages", "starts-with-assistant"],
)
def test_a_request_inside_the_limits_is_accepted(monkeypatch, messages):
    assert post(monkeypatch, body={"messages": messages}).status_code == 200


@pytest.mark.parametrize(
    "body",
    [
        {},
        {"messages": []},
        {"messages": [user(), assistant()] * 6 + [user()]},  # 13
        {"messages": [user("")]},
        {"messages": [user(MESSAGE_MARKER + "א" * 2000)]},
        {"messages": [user(), assistant()]},
        {"messages": [{"role": "system", "content": MESSAGE_MARKER}]},
        {"messages": [{"role": "user"}]},
        {"messages": [{"role": "user", "content": 5}]},
        {"messages": [{"content": MESSAGE_MARKER}]},
        {"messages": MESSAGE_MARKER},
        [user(MESSAGE_MARKER)],
    ],
    ids=[
        "no-messages",
        "empty",
        "13-messages",
        "empty-content",
        "too-long",
        "last-from-assistant",
        "system-role",
        "no-content",
        "content-not-text",
        "no-role",
        "messages-not-a-list",
        "not-an-object",
    ],
)
def test_a_request_outside_the_limits_is_422_without_an_echo(monkeypatch, caplog, body):
    backend, bedrock = services(), Bedrock(says("לא אמור לקרות"))

    with caplog.at_level(logging.DEBUG):
        response = post(monkeypatch, bedrock=bedrock, backend=backend, body=body)

    assert response.status_code == 422
    assert response.json() == INVALID
    assert untouched(bedrock, backend)
    assert MESSAGE_MARKER not in caplog.text


def test_a_body_that_is_not_json_is_422(monkeypatch):
    with make_assistant(monkeypatch, bedrock=Bedrock(says("לא"))) as client:
        response = client.post(URL, headers=THERAPIST, content=f"{{{MESSAGE_MARKER}")

    assert response.status_code == 422
    assert response.json() == INVALID


def test_the_message_limit_comes_from_the_settings(monkeypatch):
    body = {"messages": [user(), assistant(), user()]}

    response = post(monkeypatch, body=body, ASSISTANT_MAX_MESSAGES="2")

    assert response.status_code == 422


# --- 502 ------------------------------------------------------------------------------------


def converse_error() -> ClientError:
    error = {"Code": "ThrottlingException", "Message": f"upstream {MESSAGE_MARKER}"}
    return ClientError({"Error": error}, "Converse")


@pytest.mark.parametrize(
    "bedrock",
    [
        lambda: Bedrock(converse_error()),
        lambda: Bedrock(ReadTimeoutError(endpoint_url="https://bedrock.test")),
        lambda: Bedrock(says(ANSWER_MARKER, "max_tokens")),
        lambda: Bedrock(model_response([], "tool_use")),
        lambda: Bedrock(calls(brief_of("P1")), says("מוצג."), writer=converse_error()),
    ],
    ids=["client-error", "timeout", "cut-off", "no-tool-calls", "brief-writer-error"],
)
def test_bedrock_failure_returns_502_fixed_body(monkeypatch, caplog, bedrock):
    with caplog.at_level(logging.DEBUG):
        response = post(monkeypatch, bedrock=bedrock())

    assert response.status_code == 502
    assert response.json() == FAILED
    for secret in (MESSAGE_MARKER, ANSWER_MARKER, TOKEN, DANA_LEVI):
        assert secret not in caplog.text


@pytest.mark.parametrize(
    "bedrock,reason",
    [
        (lambda: Bedrock(says(ANSWER_MARKER, "max_tokens")), "stop_reason:max_tokens"),
        (lambda: Bedrock(model_response([], "tool_use")), "no_tool_calls"),
        (lambda: Bedrock(says("", "end_turn")), "empty_text"),
        (lambda: Bedrock(converse_error()), None),
    ],
    ids=["cut-off", "no-tool-calls", "empty", "client-error"],
)
def test_the_failure_log_line_has_the_invalid_output_reason_and_no_text(monkeypatch, caplog, bedrock, reason):
    with caplog.at_level(logging.DEBUG):
        response = post(monkeypatch, bedrock=bedrock())

    assert response.status_code == 502
    assert response.json() == FAILED
    line = next(r.getMessage() for r in caplog.records if r.getMessage().startswith("Assistant failed"))
    assert f"reason={reason}" in line
    for secret in (MESSAGE_MARKER, ANSWER_MARKER, "delete_everything"):
        assert secret not in caplog.text


@pytest.mark.parametrize("call", ["GET /slots", "GET /patients"])
@pytest.mark.parametrize(
    "outcome,tries",
    [(500, 2), (httpx.ReadTimeout("slow"), 2), (404, 1)],
    ids=["500", "timeout", "404"],
)
def test_a_service_failure_is_502_after_the_allowed_tries(
    monkeypatch, caplog, call, outcome, tries
):
    backend = services()
    backend.fail[call] = outcome

    with caplog.at_level(logging.DEBUG):
        response = post(monkeypatch, bedrock=Bedrock(calls(TODAY), says("לא")), backend=backend)

    assert response.status_code == 502
    assert response.json() == FAILED
    assert backend.calls().count(call) == tries
    for secret in (YOAV, NOAM, TOKEN):
        assert secret not in caplog.text


@pytest.mark.parametrize(
    "missing,answer",
    [
        ("AWS_REGION", says("לא")),
        ("BEDROCK_CHAT_MODEL_ID", says("לא")),
        ("RECORDS_URL", calls(TODAY)),
        ("APPOINTMENTS_URL", calls(TODAY)),
        ("BEDROCK_EMBEDDING_MODEL_ID", calls(handbook())),
    ],
)
def test_a_missing_setting_is_502_not_a_start_failure(monkeypatch, missing, answer):
    with make_assistant(
        monkeypatch, bedrock=Bedrock(answer, says("לא")), **{missing: None}
    ) as client:
        assert client.get("/health").status_code == 200

        response = client.post(URL, headers=THERAPIST, json={"messages": [user()]})

    assert response.status_code == 502
    assert response.json() == FAILED


# --- one slow reply does not hold up the rest ------------------------------------------------


def test_a_slow_assistant_reply_does_not_block_other_requests(monkeypatch):
    arrived, release = threading.Event(), threading.Event()

    class SlowBedrock(Bedrock):
        def converse(self, **kwargs):
            arrived.set()
            # Gives up by itself, so a blocked service fails the test instead of hanging it.
            self.released = release.wait(timeout=5)
            return super().converse(**kwargs)

    bedrock = SlowBedrock(says("איטי"))
    replies = []
    with make_assistant(monkeypatch, bedrock=bedrock) as client:
        slow = threading.Thread(
            target=lambda: replies.append(
                client.post(URL, headers=THERAPIST, json={"messages": [user()]})
            )
        )
        slow.start()
        try:
            assert arrived.wait(timeout=5)
            health = client.get("/health")
            me = client.get("/me", headers=THERAPIST)
            still_waiting = slow.is_alive()
        finally:
            release.set()
            slow.join(timeout=10)

    assert (health.status_code, me.status_code) == (200, 200)
    assert still_waiting
    assert bedrock.released  # the others were answered while the model was still busy
    assert replies[0].status_code == 200
