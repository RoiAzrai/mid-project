"""POST /patients/{patient_id}/brief: who may call it, its status codes and what never leaks."""

import logging

import httpx
import pytest
from botocore.exceptions import ClientError, ReadTimeoutError
from brief_api_fakes import (
    MODEL_MARKER,
    NAME_MARKER,
    NOTE_ID,
    NOTE_MARKER,
    OWNER,
    URL,
    FakeBedrockRuntime,
    RecordsService,
    make_api,
    therapist,
    therapist_token,
)
from brief_fakes import draft, sentence, tool_response
from conftest import bearer, cognito_token, dev_token

from schemas import Brief

FAILED = {"detail": "Brief failed"}
NOT_AUTHENTICATED = {"detail": "Not authenticated"}
FORBIDDEN = {"detail": "Forbidden"}
CALLS = ["GET patient", "GET notes", "PUT brief"]
ANSWER = draft([sentence(MODEL_MARKER, "r1")])


def post(monkeypatch, *, bedrock=None, records=None, headers=None, url=URL, **env):
    with make_api(monkeypatch, bedrock=bedrock, records=records, **env) as client:
        return client.post(url, headers=therapist() if headers is None else headers)


def converse_error() -> ClientError:
    error = {"Code": "ThrottlingException", "Message": f"upstream {NOTE_MARKER}"}
    return ClientError({"Error": error}, "Converse")


def test_the_owner_gets_the_generated_and_saved_brief(monkeypatch):
    records = RecordsService()

    response = post(monkeypatch, bedrock=FakeBedrockRuntime(ANSWER), records=records)

    assert response.status_code == 200
    brief = Brief.model_validate(response.json())
    assert brief.status == "ok"
    assert [item.text for item in brief.record_sentences] == [MODEL_MARKER]
    assert brief.record_sentences[0].sources[0].note_id == NOTE_ID
    assert records.saved == [response.json()]


def test_records_gets_the_callers_own_token(monkeypatch):
    records = RecordsService()
    token = therapist_token()

    post(monkeypatch, records=records, headers=bearer(token))

    assert records.calls == [(call, f"Bearer {token}") for call in CALLS]


def test_a_second_request_does_not_embed_an_unchanged_note_again(monkeypatch):
    bedrock = FakeBedrockRuntime()
    with make_api(monkeypatch, bedrock=bedrock) as client:
        client.post(URL, headers=therapist())
        client.post(URL, headers=therapist())

    assert sum(NOTE_MARKER in text for text in bedrock.embedder.calls) == 1


# --- 401 and 403 ----------------------------------------------------------------------------


@pytest.mark.parametrize(
    "headers", [{}, bearer("not-a-token"), {"X-Service-Secret": "anything"}]
)
def test_brief_without_a_valid_token_is_401(monkeypatch, headers):
    records, bedrock = RecordsService(), FakeBedrockRuntime()

    response = post(monkeypatch, bedrock=bedrock, records=records, headers=headers)

    assert response.status_code == 401
    assert response.json() == NOT_AUTHENTICATED
    assert (records.calls, bedrock.calls, bedrock.embedder.calls) == ([], [], [])


def test_brief_rejects_patient_token(monkeypatch):
    records, bedrock = RecordsService(), FakeBedrockRuntime()

    # The patient of this very brief: dev_token is a patient token for P1.
    response = post(monkeypatch, bedrock=bedrock, records=records, headers=bearer(dev_token()))

    assert response.status_code == 403
    assert response.json() == FORBIDDEN
    assert (records.calls, bedrock.calls, bedrock.embedder.calls) == ([], [], [])


def test_brief_for_another_therapists_patient_is_403(monkeypatch):
    records, bedrock = RecordsService(), FakeBedrockRuntime()
    with make_api(monkeypatch, bedrock=bedrock, records=records) as client:
        assert client.post(URL, headers=therapist(OWNER)).status_code == 200  # now indexed
        records.calls.clear()
        records.saved.clear()
        bedrock.calls.clear()
        bedrock.embedder.calls.clear()

        response = client.post(URL, headers=therapist("dev-t2"))

    assert response.status_code == 403
    assert response.json() == FORBIDDEN
    assert [call for call, _ in records.calls] == ["GET patient"]
    assert (records.saved, bedrock.calls, bedrock.embedder.calls) == ([], [], [])


def test_a_patient_id_that_is_not_an_id_is_403_without_a_call(monkeypatch):
    records = RecordsService()

    response = post(monkeypatch, records=records, url="/patients/a.b/brief")

    assert response.status_code == 403
    assert records.calls == []


@pytest.mark.parametrize("call", CALLS)
@pytest.mark.parametrize("status,body", [(401, NOT_AUTHENTICATED), (403, FORBIDDEN)])
def test_401_and_403_from_records_are_passed_on(monkeypatch, call, status, body):
    records = RecordsService(fail={call: status})

    response = post(monkeypatch, records=records)

    assert response.status_code == status
    assert response.json() == body
    assert [made for made, _ in records.calls].count(call) == 1
    assert records.saved == []
    if status == 401:
        assert response.headers["www-authenticate"] == "Bearer"


# --- 502 ------------------------------------------------------------------------------------


def assert_failed(response) -> None:
    assert response.status_code == 502
    assert response.json() == FAILED


@pytest.mark.parametrize(
    "answer",
    [
        converse_error(),
        ReadTimeoutError(endpoint_url="https://bedrock.test"),
        tool_response(draft(), stop_reason="max_tokens"),
        tool_response({"record_sentences": NOTE_MARKER}),
    ],
    ids=["client-error", "timeout", "cut-off", "wrong-schema"],
)
def test_bedrock_failure_returns_502_fixed_body(monkeypatch, answer):
    records = RecordsService()

    response = post(monkeypatch, bedrock=FakeBedrockRuntime(answer), records=records)

    assert_failed(response)
    assert records.saved == []


def test_an_embedding_failure_is_502(monkeypatch):
    bedrock, records = FakeBedrockRuntime(), RecordsService()
    bedrock.embedder.error = converse_error()

    assert_failed(post(monkeypatch, bedrock=bedrock, records=records))
    assert (bedrock.calls, records.saved) == ([], [])


@pytest.mark.parametrize("call", CALLS)
@pytest.mark.parametrize(
    "outcome,tries",
    [(500, 2), (503, 2), (httpx.ReadTimeout("slow"), 2), (404, 1), (409, 1), (422, 1)],
    ids=["500", "503", "timeout", "404", "409", "422"],
)
def test_a_records_failure_is_502_after_the_allowed_tries(monkeypatch, call, outcome, tries):
    records = RecordsService(fail={call: outcome})

    response = post(monkeypatch, records=records)

    assert_failed(response)
    # A write (PUT) is never tried again, so a 5xx or timeout on it is one call.
    expected = 1 if call.startswith("PUT") else tries
    assert [made for made, _ in records.calls].count(call) == expected


@pytest.mark.parametrize(
    "missing",
    ["RECORDS_URL", "AWS_REGION", "BEDROCK_CHAT_MODEL_ID", "BEDROCK_EMBEDDING_MODEL_ID"],
)
def test_a_missing_setting_is_502_not_a_start_failure(monkeypatch, missing):
    with make_api(monkeypatch, **{missing: None}) as client:
        assert client.get("/health").status_code == 200

        assert_failed(client.post(URL, headers=therapist()))


def test_an_unexpected_error_is_502_too(monkeypatch):
    assert_failed(post(monkeypatch, bedrock=FakeBedrockRuntime(RuntimeError(NOTE_MARKER))))


# --- 503 ------------------------------------------------------------------------------------


def test_brief_is_503_when_the_signing_keys_cannot_be_fetched(
    cognito_env, fake_jwks, rsa_key, monkeypatch
):
    fake_jwks.jwks = None
    records = RecordsService()
    headers = bearer(cognito_token(rsa_key, **{"cognito:groups": ["therapist"]}))

    response = post(monkeypatch, records=records, headers=headers)

    assert response.status_code == 503
    assert records.calls == []


# --- logs -----------------------------------------------------------------------------------


def test_brief_route_logs_no_names_content_ids_or_tokens(monkeypatch, caplog):
    caplog.set_level(logging.DEBUG)
    token = therapist_token()
    runs = [
        {"bedrock": FakeBedrockRuntime(ANSWER)},
        {"bedrock": FakeBedrockRuntime(converse_error())},
        {"records": RecordsService(fail={"PUT brief": 422})},
        {"records": RecordsService(fail={"GET notes": 403})},
    ]

    statuses = [post(monkeypatch, headers=bearer(token), **run).status_code for run in runs]

    assert statuses == [200, 502, 502, 403]
    assert "Brief failed: error=ClientError" in caplog.text
    # httpx logs each call's URL, with the patient id, as the other services' access logs do.
    own = "\n".join(r.getMessage() for r in caplog.records if r.name == "briefs")
    assert "P1" not in own
    for secret in (NAME_MARKER, NOTE_MARKER, MODEL_MARKER, token):
        assert secret not in caplog.text
