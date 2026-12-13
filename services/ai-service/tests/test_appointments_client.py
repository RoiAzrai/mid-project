import logging
import traceback

import httpx
import pytest

from appointments_client import AppointmentsClient, AppointmentsError
from config import get_settings

TOKEN = "caller-token-abc"
MARKER = "synthetic-upstream-text-never-log"
FIRST, LAST = "2026-12-07T22:00:00Z", "2026-12-08T21:59:59Z"
SLOT = {
    "slot_id": "2026-12-08T07:00:00Z",
    "start_time": "2026-12-08T07:00:00Z",
    "end_time": "2026-12-08T07:50:00Z",
    "status": "booked",
    "published": True,
    "patient_id": "P1",
}


@pytest.fixture(autouse=True)
def appointments_url(monkeypatch):
    monkeypatch.setenv("APPOINTMENTS_URL", "http://appointments.test")


def client_for(*outcomes) -> tuple[AppointmentsClient, list[httpx.Request]]:
    """Answers with the outcomes in order, then repeats the last one."""
    queued, requests = list(outcomes), []

    def handle(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        outcome = queued.pop(0) if len(queued) > 1 else queued[0]
        if isinstance(outcome, type):
            raise outcome("boom", request=request)
        return httpx.Response(outcome[0], json=outcome[1])

    return AppointmentsClient(get_settings(), transport=httpx.MockTransport(handle)), requests


def test_list_slots_forwards_the_range_and_only_the_callers_token():
    client, requests = client_for((200, [SLOT]))
    [slot] = client.list_slots(TOKEN, FIRST, LAST)
    assert (slot.status, slot.patient_id, slot.start_time.hour) == ("booked", "P1", 7)
    [request] = requests
    assert (request.method, request.url.path) == ("GET", "/slots")
    assert dict(request.url.params) == {"from": FIRST, "to": LAST}
    assert request.headers["authorization"] == f"Bearer {TOKEN}"
    assert "cookie" not in request.headers
    assert "x-service-secret" not in request.headers


def test_no_slots():
    client, _ = client_for((200, []))
    assert client.list_slots(TOKEN, FIRST, LAST) == []


@pytest.mark.parametrize("status", [400, 401, 403, 404, 422, 429])
def test_appointments_4xx_not_retried(status):
    client, requests = client_for((status, {"detail": MARKER}))
    with pytest.raises(AppointmentsError) as excinfo:
        client.list_slots(TOKEN, FIRST, LAST)
    assert excinfo.value.status == status
    assert len(requests) == 1


@pytest.mark.parametrize(
    "outcome,status",
    [((500, {}), 500), ((503, {}), 503), (httpx.ReadTimeout, None), (httpx.ConnectError, None)],
)
def test_appointments_5xx_or_timeout_is_tried_service_max_tries_times(monkeypatch, outcome, status):
    monkeypatch.setenv("SERVICE_MAX_TRIES", "3")
    monkeypatch.setenv("SERVICE_TIMEOUT_SECONDS", "7")
    client, requests = client_for(outcome)
    with pytest.raises(AppointmentsError) as excinfo:
        client.list_slots(TOKEN, FIRST, LAST)
    assert excinfo.value.status == status
    assert len(requests) == 3
    assert set(requests[0].extensions["timeout"].values()) == {7}


@pytest.mark.parametrize(
    "body",
    [
        {"detail": MARKER},
        # What a patient's token would get: no status or patient_id.
        [{k: SLOT[k] for k in ("slot_id", "start_time", "end_time")}],
        [{**SLOT, "start_time": MARKER}],
        [{**SLOT, "start_time": "2026-12-08T07:00:00"}],
    ],
    ids=["not a list", "a patient's view", "not a time", "no offset"],
)
def test_unusable_answer_fails_without_a_retry_or_a_quote(body):
    client, requests = client_for((200, body))
    with pytest.raises(AppointmentsError) as excinfo:
        client.list_slots(TOKEN, FIRST, LAST)
    assert len(requests) == 1
    assert MARKER not in "".join(traceback.format_exception(excinfo.value))


def test_missing_appointments_url_fails_the_call_not_the_start(monkeypatch):
    monkeypatch.delenv("APPOINTMENTS_URL")
    client, requests = client_for((200, []))
    with pytest.raises(AppointmentsError) as excinfo:
        client.list_slots(TOKEN, FIRST, LAST)
    assert excinfo.value.status is None
    assert requests == []


@pytest.mark.parametrize("outcome", [(403, {"detail": MARKER}), (500, {}), httpx.ReadTimeout])
def test_appointments_client_never_logs_the_token_or_content(caplog, outcome):
    caplog.set_level(logging.DEBUG)
    client, _ = client_for(outcome)
    with pytest.raises(AppointmentsError) as excinfo:
        client.list_slots(TOKEN, FIRST, LAST)
    shown = "".join(traceback.format_exception(excinfo.value)) + caplog.text
    assert TOKEN not in shown and MARKER not in shown


def test_list_patient_appointments_calls_the_therapist_route_with_only_the_callers_token():
    client, requests = client_for((200, [{"start_time": "2026-12-08T07:00:00Z", "status": "booked"}]))
    [appointment] = client.list_patient_appointments(TOKEN, "P1")
    assert (appointment.status, appointment.start_time.hour) == ("booked", 7)
    [request] = requests
    assert (request.method, request.url.path) == ("GET", "/therapist/patients/P1/appointments")
    assert request.headers["authorization"] == f"Bearer {TOKEN}"


@pytest.mark.parametrize("patient_id", ["../x", "a/b", "", "a.b"])
def test_a_patient_id_that_is_not_plain_is_refused_as_403_without_a_call(patient_id):
    client, requests = client_for((200, []))
    with pytest.raises(AppointmentsError) as raised:
        client.list_patient_appointments(TOKEN, patient_id)
    assert raised.value.status == 403 and requests == []
