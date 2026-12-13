"""Publishing, listing and withdrawing slots, the patient's appointments, and hygiene."""

import logging
import os
from datetime import UTC, datetime, timedelta

import boto3
import pytest
from botocore.exceptions import ClientError
from conftest import (
    appointments,
    at,
    book,
    list_slots,
    new_slot,
    patient,
    publish_slot,
    seed,
    set_published,
    stored,
    therapist,
    unbook,
    utc_text,
    withdraw,
)
from fastapi.testclient import TestClient

import db

NOT_FOUND = {"detail": "Slot not found"}


def ids(slots: list[dict]) -> list[str]:
    return [slot["slot_id"] for slot in slots]


def end_of(start: str) -> str:
    return utc_text(datetime.fromisoformat(start) + timedelta(minutes=50))


# --- publish ----------------------------------------------------------------------------


def test_publish_slot_returns_201_and_stores_item(client, table):
    start = at(7)
    response = publish_slot(client, start)
    assert response.status_code == 201
    assert response.json() == {
        "slot_id": start,
        "start_time": start,
        "end_time": end_of(start),
        "status": "free",
        "published": True,
        "patient_id": None,
    }
    [item] = stored(table)
    assert set(item) == {
        "therapist_id", "start_time", "end_time", "status", "published", "created_at", "updated_at",
    }
    assert item["therapist_id"] == "dev-t1"
    assert datetime.strptime(item["created_at"], "%Y-%m-%dT%H:%M:%SZ")


def test_publish_defaults_to_published(client, table):
    response = client.post("/slots", json={"start_time": at(7)}, headers=therapist())
    assert response.json()["published"] is True


def test_start_with_offset_is_stored_as_utc(client, table):
    start = at(7, hour=7)
    response = publish_slot(client, start.replace("T07:00:00Z", "T09:00:00+02:00"))
    assert response.status_code == 201
    assert response.json()["slot_id"] == start
    assert stored(table)[0]["start_time"] == start


def test_slot_length_comes_from_settings(table, monkeypatch):
    from main import create_app

    monkeypatch.setenv("SLOT_MINUTES", "30")
    start = at(7)
    with TestClient(create_app()) as client:
        end = publish_slot(client, start).json()["end_time"]
    assert end == start.replace("T07:00", "T07:30")


@pytest.mark.parametrize(
    "start",
    [
        "2999-01-01T07:00:00",  # no offset
        "2999-01-01",
        "2999-01-01T07:00:30Z",  # seconds not 0
        "2999-01-01T07:00:00.5Z",
        "2999-01-01T07:00:00+02:00:30",
        "not-a-time",
        "",
        32503680000,  # a number is not a time with an offset
        "32503680000",
        None,
        "9999-12-31T23:30:00Z",  # the end time would overflow
        "9999-12-31T23:00:00-05:00",
        "0001-01-01T00:00:00+05:00",
    ],
)
def test_naive_or_past_start_is_422(client, table, start):
    assert publish_slot(client, start).status_code == 422
    assert publish_slot(client, at(-1)).status_code == 422
    assert publish_slot(client, utc_text(datetime.now(UTC).replace(second=0))).status_code == 422
    assert stored(table) == []


@pytest.mark.parametrize(
    "extra",
    [{"therapist_id": "dev-t2"}, {"patient_id": "P1"}, {"end_time": "2999-01-01T09:00:00Z"}],
)
def test_publish_rejects_extra_field(client, table, extra):
    response = client.post("/slots", json={"start_time": at(7), **extra}, headers=therapist())
    assert response.status_code == 422
    assert stored(table) == []


@pytest.mark.parametrize("published", ["true", 1, None])
def test_publish_flag_must_be_boolean(client, table, published):
    assert publish_slot(client, at(7), published=published).status_code == 422


@pytest.mark.parametrize("hour, minute", [(7, 0), (7, 49), (6, 11)])
def test_overlapping_slot_gets_409(client, table, hour, minute):
    new_slot(client, at(7, hour=7))
    before = stored(table)
    assert publish_slot(client, at(7, hour=hour, minute=minute)).status_code == 409
    assert stored(table) == before


@pytest.mark.parametrize("hour, minute", [(7, 50), (6, 10)])
def test_adjacent_slot_is_allowed(client, table, hour, minute):
    new_slot(client, at(7, hour=7))
    assert publish_slot(client, at(7, hour=hour, minute=minute)).status_code == 201


def test_booked_and_unpublished_slots_also_block_overlap(client, table):
    booked = new_slot(client, at(7))
    book(client, booked)
    new_slot(client, at(8), published=False)
    assert publish_slot(client, at(7, minute=10)).status_code == 409
    assert publish_slot(client, at(8, minute=10)).status_code == 409


def test_overlap_uses_the_stored_end_time(client, table):
    # A slot saved when slots were longer still blocks its whole length.
    seed(table, at(7, hour=5), end_time=at(7, hour=8))
    assert publish_slot(client, at(7, hour=7)).status_code == 409


def test_other_therapists_slot_does_not_block(client, table):
    new_slot(client, at(7))
    assert publish_slot(client, at(7), therapist_id="dev-t2").status_code == 201


def test_cancelled_time_can_be_published_again(client, table):
    slot_id = new_slot(client)
    book(client, slot_id)
    withdraw(client, slot_id)
    assert publish_slot(client, slot_id).status_code == 201
    [item] = stored(table)
    assert (item["status"], "patient_id" in item) == ("free", False)
    # A cancelled slot does not block an overlapping time either.
    withdraw(client, slot_id)
    assert publish_slot(client, at(7, minute=10)).status_code == 201


def test_publish_conditional_write_conflict_is_409(client, table, monkeypatch):
    # Two publishes of one time: the second passed the overlap read before the first wrote.
    slot_id = new_slot(client)
    book(client, slot_id)
    before = stored(table)
    monkeypatch.setattr(db.Database, "list_slots", lambda *args: [])
    assert publish_slot(client, slot_id).status_code == 409
    assert stored(table) == before


# --- list -------------------------------------------------------------------------------


def test_therapist_sees_all_own_slots(client, table):
    past = seed(table, at(-3))
    booked = new_slot(client, at(7))
    book(client, booked)
    hidden = new_slot(client, at(8), published=False)
    cancelled = new_slot(client, at(9))
    withdraw(client, cancelled)
    new_slot(client, at(10), therapist_id="dev-t2")
    slots = list_slots(client, therapist())
    assert ids(slots) == [past, booked, hidden, cancelled]
    assert slots[1] == {
        "slot_id": booked,
        "start_time": booked,
        "end_time": end_of(booked),
        "status": "booked",
        "published": True,
        "patient_id": "P1",
    }


def test_patient_never_sees_unpublished_slots(client, table):
    visible = new_slot(client, at(7))
    new_slot(client, at(8), published=False)
    hidden_later = new_slot(client, at(9))
    set_published(client, hidden_later, False)
    assert ids(list_slots(client, patient())) == [visible]
    assert ids(list_slots(client, patient(), **{"from": at(8), "to": at(10)})) == []


def test_patient_never_sees_other_therapists_slots(client, table):
    mine = new_slot(client, at(7))
    new_slot(client, at(8), therapist_id="dev-t2")
    assert ids(list_slots(client, patient())) == [mine]
    spoofed = list_slots(client, patient(), therapist_id="dev-t2", patient_id="P9")
    assert ids(spoofed) == [mine]


def test_patient_slot_list_has_no_patient_ids(client, table):
    start = new_slot(client, at(7))
    taken = new_slot(client, at(8))
    book(client, taken, patient("P2"))
    assert list_slots(client, patient()) == [
        {"slot_id": start, "start_time": start, "end_time": end_of(start)}
    ]


def test_patient_list_excludes_past_and_booked_slots(client, table):
    seed(table, at(-1))
    seed(table, utc_text(datetime.now(UTC) - timedelta(minutes=1)))
    free = new_slot(client, at(7))
    book(client, new_slot(client, at(8)))
    withdraw(client, new_slot(client, at(9)))
    assert ids(list_slots(client, patient())) == [free]
    assert ids(list_slots(client, patient(), **{"from": at(-5)})) == [free]
    assert list_slots(client, patient(), to=at(-1)) == []


def test_list_range_is_inclusive_and_accepts_offsets(client, table):
    first, second, third = (new_slot(client, at(days)) for days in (7, 8, 9))
    for headers in (therapist(), patient()):
        assert ids(list_slots(client, headers, **{"from": second})) == [second, third]
        assert ids(list_slots(client, headers, to=second)) == [first, second]
        offset = second.replace("T07:00:00Z", "T09:00:00+02:00")
        assert ids(list_slots(client, headers, **{"from": offset, "to": offset})) == [second]
        assert list_slots(client, headers, **{"from": third, "to": first}) == []


@pytest.mark.parametrize("name", ["from", "to"])
@pytest.mark.parametrize("value", ["2999-01-01T07:00:00", "tomorrow", "9999-12-31T23:00:00-05:00"])
def test_list_with_bad_range_is_422(client, table, name, value):
    for headers in (therapist(), patient()):
        assert client.get("/slots", params={name: value}, headers=headers).status_code == 422


def test_list_reads_every_page(client, table, monkeypatch):
    first, second = new_slot(client, at(7)), new_slot(client, at(8))
    database = client.app.state.db
    query = database.client.query
    monkeypatch.setattr(database.client, "query", lambda **kwargs: query(**kwargs, Limit=1))
    assert ids(list_slots(client, therapist())) == [first, second]


# --- publish flag -----------------------------------------------------------------------


def test_unpublish_and_publish_again(client, table):
    slot_id = new_slot(client)
    response = set_published(client, slot_id, False)
    assert (response.status_code, response.json()["published"]) == (200, False)
    assert list_slots(client, patient()) == []
    assert set_published(client, slot_id, True).json()["published"] is True
    assert ids(list_slots(client, patient())) == [slot_id]


def test_cannot_unpublish_booked_slot(client, table):
    slot_id = new_slot(client)
    book(client, slot_id)
    before = stored(table)
    assert set_published(client, slot_id, False).status_code == 409
    assert stored(table) == before


def test_cannot_change_publish_flag_of_cancelled_or_started_slot(client, table):
    cancelled = new_slot(client)
    withdraw(client, cancelled)
    started = seed(table, at(-1))
    before = stored(table)
    for slot_id in (cancelled, started):
        assert set_published(client, slot_id, False).status_code == 409
    assert stored(table) == before


@pytest.mark.parametrize("body", [{}, {"published": "no"}, {"published": True, "status": "free"}])
def test_publish_flag_body_is_validated(client, table, body):
    slot_id = new_slot(client)
    response = client.put(f"/slots/{slot_id}/publish", json=body, headers=therapist())
    assert response.status_code == 422


@pytest.mark.parametrize("slot_id", [None, "nonsense", "x" * 2000, "2999-01-01T07:00:00+00:00"])
def test_unknown_slot_is_404(client, table, slot_id):
    slot_id = slot_id or at(30)
    for response in (
        set_published(client, slot_id, True),
        withdraw(client, slot_id),
        book(client, slot_id),
        unbook(client, slot_id),
    ):
        assert (response.status_code, response.json()) == (404, NOT_FOUND)
    assert stored(table) == []


# --- withdraw ---------------------------------------------------------------------------


def test_therapist_withdraws_free_slot(client, table):
    slot_id = new_slot(client)
    response = withdraw(client, slot_id)
    assert response.status_code == 200
    assert response.json()["status"] == "cancelled"
    assert list_slots(client, patient()) == []


def test_withdraw_twice_or_after_start_is_409(client, table):
    slot_id = new_slot(client)
    withdraw(client, slot_id)
    started_free = seed(table, at(-1))
    started_booked = seed(table, at(-2), status="booked", patient_id="P1")
    before = stored(table)
    for target in (slot_id, started_free, started_booked):
        assert withdraw(client, target).status_code == 409
    assert stored(table) == before


# --- the patient's appointments ---------------------------------------------------------


def test_patient_appointments_lists_own_bookings_with_status(client, table):
    past = seed(table, at(-3), status="booked", patient_id="P1")
    later, sooner = new_slot(client, at(9)), new_slot(client, at(7))
    for slot_id in (later, sooner):
        book(client, slot_id)
    book(client, new_slot(client, at(8)), patient("P2"))
    new_slot(client, at(10))
    result = appointments(client)
    assert ids(result) == [past, sooner, later]
    assert result[1] == {
        "slot_id": sooner,
        "start_time": sooner,
        "end_time": end_of(sooner),
        "status": "booked",
    }


def test_patient_appointments_are_filtered_by_therapist(client, table):
    # The index is keyed by patient only: the same id under another therapist must not leak.
    mine = new_slot(client, at(7))
    book(client, mine)
    seed(table, at(8), therapist_id="dev-t2", status="booked", patient_id="P1")
    assert ids(appointments(client)) == [mine]


# --- DynamoDB errors --------------------------------------------------------------------


def fail_with(client, monkeypatch, method: str, code: str) -> None:
    database = client.app.state.db
    error = getattr(database.client.exceptions, code, ClientError)

    def failed(**kwargs):
        raise error({"Error": {"Code": code, "Message": "failed"}}, method)

    monkeypatch.setattr(database.client, method, failed)


CALLS = {
    "put_item": lambda client, slot_id: publish_slot(client, at(20)),
    "update_item": book,
}


@pytest.mark.parametrize("method", sorted(CALLS))
def test_conditional_check_failure_maps_to_409(client, table, monkeypatch, method):
    slot_id = new_slot(client)
    fail_with(client, monkeypatch, method, "ConditionalCheckFailedException")
    assert CALLS[method](client, slot_id).status_code == 409


@pytest.mark.parametrize("method", sorted(CALLS))
@pytest.mark.parametrize(
    "code",
    ["ProvisionedThroughputExceededException", "TransactionConflictException", "ValidationException"],
)
def test_other_dynamodb_error_stays_500(client, table, monkeypatch, method, code):
    slot_id = new_slot(client)
    before = stored(table)
    fail_with(client, monkeypatch, method, code)
    unraised = TestClient(client.app, raise_server_exceptions=False)
    assert CALLS[method](unraised, slot_id).status_code == 500
    assert stored(table) == before


# --- hygiene ----------------------------------------------------------------------------


def test_patient_text_never_logged(client, table, caplog, capsys):
    # Appointments hold no patient text; the ids and tokens must not reach the logs either.
    headers = patient("ZZPATIENT", "ZZTHERAPIST")
    owner = therapist("ZZTHERAPIST")
    with caplog.at_level(logging.DEBUG):
        slot_id = new_slot(client, therapist_id="ZZTHERAPIST")
        assert list_slots(client, headers)
        assert book(client, slot_id, headers).status_code == 201
        assert book(client, slot_id, headers).status_code == 409
        assert appointments(client, "ZZPATIENT", headers)
        assert list_slots(client, owner)
        assert unbook(client, slot_id, headers).status_code == 200
        assert withdraw(client, slot_id, owner).status_code == 200
        # Rejected requests must not log the input either.
        client.post("/slots", json={"start_time": "ZZINPUT"}, headers=owner)
    # httpx is the test client here: it logs the URL it calls. The service does not use it.
    logged = "\n".join(r.getMessage() for r in caplog.records if r.name != "httpx")
    output = logged + "".join(capsys.readouterr())
    token = headers["Authorization"].removeprefix("Bearer ")
    for secret in ("ZZPATIENT", "ZZTHERAPIST", "ZZINPUT", token):
        assert secret not in output


def test_tests_use_fake_aws_credentials(aws):
    # Two layers: conftest's fake keys outside moto, moto's own placeholder inside it.
    assert aws.key_before_moto == "testing"
    assert boto3.session.Session().get_credentials().access_key == "FOOBARKEY"
    assert os.environ["AWS_SHARED_CREDENTIALS_FILE"] == os.devnull
    assert os.environ["AWS_CONFIG_FILE"] == os.devnull
    assert "AWS_PROFILE" not in os.environ


# --- the therapist's view of one patient's appointments ----------------------------------

PATIENT_APPOINTMENTS = "/therapist/patients/P1/appointments"


def test_therapist_lists_appointments_with_one_patient_200(client, table):
    past = seed(table, at(-3), status="booked", patient_id="P1")
    later, sooner = new_slot(client, at(9)), new_slot(client, at(7))
    for slot_id in (later, sooner):
        book(client, slot_id)
    book(client, new_slot(client, at(8)), patient("P2"))
    new_slot(client, at(10))
    response = client.get(PATIENT_APPOINTMENTS, headers=therapist())
    assert response.status_code == 200
    assert response.json() == [
        {"start_time": start, "status": "booked"} for start in (past, sooner, later)
    ]


def test_therapist_sees_a_withdrawn_appointment_as_cancelled(client, table):
    slot_id = new_slot(client)
    book(client, slot_id)
    withdraw(client, slot_id)
    response = client.get(PATIENT_APPOINTMENTS, headers=therapist())
    assert response.json() == [{"start_time": slot_id, "status": "cancelled"}]


def test_therapist_does_not_see_another_therapists_appointments_with_that_id(client, table):
    mine = new_slot(client, at(7))
    book(client, mine)
    seed(table, at(8), therapist_id="dev-t2", status="booked", patient_id="P1")
    assert [i["start_time"] for i in client.get(PATIENT_APPOINTMENTS, headers=therapist()).json()] == [mine]
    # The other therapist asking for the same id gets only theirs.
    other = client.get(PATIENT_APPOINTMENTS, headers=therapist("dev-t2")).json()
    assert [i["start_time"] for i in other] == [at(8)]


def test_patient_with_no_appointments_gets_an_empty_list_200(client, table):
    response = client.get("/therapist/patients/NOBODY/appointments", headers=therapist())
    assert (response.status_code, response.json()) == (200, [])


def test_patient_appointments_for_therapist_without_token_401(client, table):
    for headers in ({}, {"Authorization": "Bearer garbage"}):
        assert client.get(PATIENT_APPOINTMENTS, headers=headers).status_code == 401


def test_patient_cannot_use_the_therapist_appointments_route_403(client, table):
    book(client, new_slot(client))
    response = client.get(PATIENT_APPOINTMENTS, headers=patient())
    assert (response.status_code, response.json()) == (403, {"detail": "Forbidden"})


def test_patient_id_with_odd_characters_is_422(client, table):
    response = client.get("/therapist/patients/a.b/appointments", headers=therapist())
    assert response.status_code == 422
