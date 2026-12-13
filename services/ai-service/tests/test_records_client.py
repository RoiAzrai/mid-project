import json
import logging
import traceback

import httpx
import pytest

from config import get_settings
from records_client import RecordsClient, RecordsError

TOKEN = "caller-token-abc"
NOTE_TEXT = "synthetic-note-text-never-log"
PATIENT = {
    "patient_id": "P1",
    "display_name": "synthetic-name-never-log",
    "treatment_approaches": [],
    "focus_topics": ["שינה"],
    "index_event": None,
}
NOTE = {
    "note_id": "20261201T070000000000Z-0123456789abcdef",
    "patient_id": "P1",
    "type": "written",
    "status": "approved",
    "text": NOTE_TEXT,
    "homework": None,
    "s3_key": None,
    "published": False,
    "created_at": "2026-12-01T07:00:00Z",
    "updated_at": "2026-12-01T07:00:00Z",
}
BRIEF = {
    "status": "not_enough_information",
    "generated_at": "2026-12-01T07:00:00Z",
    "prompt_version": "brief-v1",
    "record_sentences": [],
    "suggestions": [],
}


class FakeRecords:
    """Answers with the queued outcomes in order, then repeats the last one.

    An outcome is a (status, body) pair or an httpx exception class.
    """

    def __init__(self, *outcomes):
        self.outcomes = list(outcomes)
        self.requests: list[httpx.Request] = []

    def __call__(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        outcome = self.outcomes.pop(0) if len(self.outcomes) > 1 else self.outcomes[0]
        if isinstance(outcome, type):
            raise outcome("boom", request=request)
        status, body = outcome
        if isinstance(body, bytes):
            return httpx.Response(status, content=body)
        return httpx.Response(status, json=body)


@pytest.fixture(autouse=True)
def records_url(monkeypatch):
    monkeypatch.setenv("RECORDS_URL", "http://records.test")


def client_for(fake: FakeRecords) -> RecordsClient:
    return RecordsClient(get_settings(), transport=httpx.MockTransport(fake))


CALLS = {
    "get_patient": lambda client: client.get_patient(TOKEN, "P1"),
    "list_notes": lambda client: client.list_notes(TOKEN, "P1"),
    "save_brief": lambda client: client.save_brief(TOKEN, "P1", BRIEF),
    "list_patients": lambda client: client.list_patients(TOKEN),
}


def test_get_patient():
    fake = FakeRecords((200, PATIENT))
    patient = client_for(fake).get_patient(TOKEN, "P1")
    assert (patient.patient_id, patient.focus_topics) == ("P1", ["שינה"])
    [request] = fake.requests
    assert (request.method, str(request.url)) == ("GET", "http://records.test/patients/P1")


def test_list_patients_gives_ids_and_names_only():
    fake = FakeRecords((200, [PATIENT]))
    [patient] = client_for(fake).list_patients(TOKEN)
    # The gender is the only profile field besides the name; no clinical field reaches the model.
    assert patient.model_dump() == {
        "patient_id": "P1",
        "display_name": PATIENT["display_name"],
        "gender": None,
    }
    assert PATIENT["display_name"] not in repr(patient)
    [request] = fake.requests
    assert (request.method, str(request.url)) == ("GET", "http://records.test/patients")


def test_no_patients():
    assert client_for(FakeRecords((200, []))).list_patients(TOKEN) == []


def test_list_notes():
    fake = FakeRecords((200, [NOTE]))
    [note] = client_for(fake).list_notes(TOKEN, "P1")
    assert (note.note_id, note.type, note.status) == (NOTE["note_id"], "written", "approved")
    assert (note.text, note.homework) == (NOTE_TEXT, None)
    assert (note.created_at, note.updated_at) == (NOTE["created_at"], NOTE["updated_at"])
    assert str(fake.requests[0].url) == "http://records.test/patients/P1/notes"


def test_save_brief():
    fake = FakeRecords((200, BRIEF))
    client_for(fake).save_brief(TOKEN, "P1", BRIEF)
    [request] = fake.requests
    assert (request.method, str(request.url)) == ("PUT", "http://records.test/patients/P1/brief")
    assert json.loads(request.content) == BRIEF


@pytest.mark.parametrize("call", CALLS.values(), ids=CALLS)
def test_records_client_forwards_only_the_callers_token(monkeypatch, call):
    monkeypatch.setenv("SUMMARY_SERVICE_SECRET", "service-secret-not-for-records")
    fake = FakeRecords((403, {}))
    with pytest.raises(RecordsError):
        call(client_for(fake))
    [request] = fake.requests
    assert request.headers["authorization"] == f"Bearer {TOKEN}"
    assert "x-service-secret" not in request.headers
    assert "cookie" not in request.headers
    assert "service-secret-not-for-records" not in str(request.headers)


def test_one_callers_token_is_not_kept_for_the_next():
    fake = FakeRecords((200, PATIENT))
    client = client_for(fake)
    client.get_patient("token-of-first", "P1")
    client.get_patient("token-of-second", "P1")
    assert [r.headers["authorization"] for r in fake.requests] == [
        "Bearer token-of-first",
        "Bearer token-of-second",
    ]


@pytest.mark.parametrize("call", CALLS.values(), ids=CALLS)
@pytest.mark.parametrize("status", [400, 401, 403, 404, 422, 429])
def test_records_4xx_not_retried(call, status):
    fake = FakeRecords((status, {"detail": NOTE_TEXT}))
    with pytest.raises(RecordsError) as excinfo:
        call(client_for(fake))
    assert excinfo.value.status == status
    assert len(fake.requests) == 1


@pytest.mark.parametrize("call", CALLS.values(), ids=CALLS)
@pytest.mark.parametrize(
    "outcome,status",
    [
        ((500, {}), 500),
        ((503, {}), 503),
        (httpx.ConnectTimeout, None),
        (httpx.ReadTimeout, None),
        (httpx.ConnectError, None),
    ],
)
def test_records_5xx_or_timeout_is_tried_service_max_tries_times(monkeypatch, call, outcome, status):
    monkeypatch.setenv("SERVICE_MAX_TRIES", "3")
    fake = FakeRecords(outcome)
    with pytest.raises(RecordsError) as excinfo:
        call(client_for(fake))
    assert excinfo.value.status == status
    # Only a read is tried again; the PUT of a brief is a write and is sent once.
    assert len(fake.requests) == (1 if call is CALLS["save_brief"] else 3)


def test_a_retry_can_succeed():
    fake = FakeRecords((502, {}), (200, PATIENT))
    assert client_for(fake).get_patient(TOKEN, "P1").patient_id == "P1"
    assert len(fake.requests) == 2


def test_each_try_uses_the_configured_timeout(monkeypatch):
    monkeypatch.setenv("SERVICE_TIMEOUT_SECONDS", "7")
    fake = FakeRecords((500, {}))
    with pytest.raises(RecordsError):
        client_for(fake).get_patient(TOKEN, "P1")
    assert len(fake.requests) == 2
    for request in fake.requests:
        assert set(request.extensions["timeout"].values()) == {7}


def test_a_redirect_is_not_followed():
    fake = FakeRecords((307, {}))
    with pytest.raises(RecordsError):
        client_for(fake).get_patient(TOKEN, "P1")
    assert len(fake.requests) == 1


@pytest.mark.parametrize("body", [b"not json " + NOTE_TEXT.encode(), {"detail": NOTE_TEXT}])
@pytest.mark.parametrize("name", ["get_patient", "list_notes", "list_patients"])
def test_unusable_answer_fails_without_a_retry_or_a_quote(name, body):
    fake = FakeRecords((200, body))
    with pytest.raises(RecordsError) as excinfo:
        CALLS[name](client_for(fake))
    assert len(fake.requests) == 1
    assert NOTE_TEXT not in "".join(traceback.format_exception(excinfo.value))


@pytest.mark.parametrize("patient_id", ["", ".", "..", "P1/notes", "P1?x=1", "P1#x", "P1%2F", "a" * 65])
@pytest.mark.parametrize("name", ["get_patient", "list_notes", "save_brief"])
def test_a_patient_id_cannot_change_the_path(name, patient_id):
    fake = FakeRecords((200, PATIENT))
    client = client_for(fake)
    method = getattr(client, name)
    args = (BRIEF,) if name == "save_brief" else ()
    with pytest.raises(RecordsError) as excinfo:
        method(TOKEN, patient_id, *args)
    # The same answer records-service gives for a patient that is not the caller's.
    assert excinfo.value.status == 403
    assert fake.requests == []


def test_missing_records_url_fails_the_call_not_the_start(monkeypatch):
    monkeypatch.delenv("RECORDS_URL")
    fake = FakeRecords((200, PATIENT))
    client = client_for(fake)
    with pytest.raises(RecordsError) as excinfo:
        client.get_patient(TOKEN, "P1")
    assert excinfo.value.status is None
    assert fake.requests == []


@pytest.mark.parametrize("call", CALLS.values(), ids=CALLS)
@pytest.mark.parametrize(
    "outcome", [(200, [NOTE]), (403, {"detail": NOTE_TEXT}), (500, {}), httpx.ReadTimeout]
)
def test_records_client_never_logs_the_token_or_content(caplog, call, outcome):
    caplog.set_level(logging.DEBUG)
    try:
        call(client_for(FakeRecords(outcome)))
    except RecordsError as exc:
        text = "".join(traceback.format_exception(exc))
        assert TOKEN not in text and NOTE_TEXT not in text
    assert TOKEN not in caplog.text
    assert NOTE_TEXT not in caplog.text
    assert PATIENT["display_name"] not in caplog.text


def test_saved_brief_gives_only_its_date_and_none_when_there_is_no_brief():
    fake = FakeRecords((200, {"generated_at": "2026-11-30T09:00:00Z", "status": "ok", "record_sentences": []}))
    assert client_for(fake).get_saved_brief(TOKEN, "P1").model_dump() == {"generated_at": "2026-11-30T09:00:00Z"}
    assert fake.requests[0].url.path == "/patients/P1/brief"
    assert client_for(FakeRecords((404, {"detail": "No brief saved"}))).get_saved_brief(TOKEN, "P1") is None


def test_saved_brief_403_is_raised():
    with pytest.raises(RecordsError) as raised:
        client_for(FakeRecords((403, {}))).get_saved_brief(TOKEN, "P1")
    assert raised.value.status == 403


def test_clinic_files_have_no_id_and_use_the_callers_token():
    file = {"id": "x", "name": "a.md", "title": "t", "version": "1", "size": 3, "uploaded_at": "u", "uploaded_by": "b"}
    fake = FakeRecords((200, [file]))
    [listed] = client_for(fake).list_clinic_files(TOKEN)
    assert "id" not in listed.model_dump()
    [request] = fake.requests
    assert (request.url.path, request.headers["authorization"]) == ("/clinic/files", f"Bearer {TOKEN}")
