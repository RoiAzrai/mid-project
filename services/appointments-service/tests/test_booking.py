"""Booking and the two kinds of cancelling."""

from datetime import UTC, datetime, timedelta

from conftest import (
    appointments,
    at,
    book,
    list_slots,
    new_slot,
    patient,
    seed,
    set_published,
    stored,
    therapist,
    unbook,
    utc_text,
    withdraw,
)

NOT_FOUND = {"detail": "Slot not found"}


# --- book -------------------------------------------------------------------------------


def test_booking_returns_201_and_marks_slot_booked(client, table):
    slot_id = new_slot(client)
    response = book(client, slot_id)
    assert response.status_code == 201
    body = response.json()
    assert set(body) == {"slot_id", "start_time", "end_time", "status"}
    assert (body["slot_id"], body["status"]) == (slot_id, "booked")
    [item] = stored(table)
    assert (item["status"], item["patient_id"]) == ("booked", "P1")


def test_patient_may_hold_several_bookings(client, table):
    for days in (7, 8, 9):
        assert book(client, new_slot(client, at(days))).status_code == 201
    assert len(appointments(client)) == 3


def test_booking_is_a_single_conditional_write(client, table, monkeypatch):
    slot_id = new_slot(client)
    database = client.app.state.db
    calls = []
    for name in ("get_item", "query", "put_item", "update_item"):
        real = getattr(database.client, name)

        def record(name=name, real=real, **kwargs):
            calls.append(name)
            return real(**kwargs)

        monkeypatch.setattr(database.client, name, record)
    assert book(client, slot_id).status_code == 201
    assert calls == ["update_item"]


def test_second_booking_gets_409(client, table):
    slot_id = new_slot(client)
    assert book(client, slot_id).status_code == 201
    before = stored(table)
    assert book(client, slot_id, patient("P2")).status_code == 409
    assert book(client, slot_id).status_code == 409  # a repeat by the same patient too
    assert stored(table) == before


def test_booking_unpublished_slot_is_refused(client, table):
    slot_id = new_slot(client, published=False)
    before = stored(table)
    refused = book(client, slot_id)
    missing = book(client, at(30))
    assert (refused.status_code, refused.json()) == (404, NOT_FOUND)
    assert refused.content == missing.content
    assert stored(table) == before


def test_booking_cancelled_slot_gets_409(client, table):
    slot_id = new_slot(client)
    withdraw(client, slot_id)
    before = stored(table)
    assert book(client, slot_id).status_code == 409
    assert stored(table) == before


def test_booking_started_slot_gets_409(client, table):
    long_ago = seed(table, at(-1))
    just_now = seed(table, utc_text(datetime.now(UTC) - timedelta(seconds=1)))
    before = stored(table)
    for slot_id in (long_ago, just_now):
        assert book(client, slot_id).status_code == 409
    assert stored(table) == before


def test_booking_ignores_patient_id_from_body_and_query(client, table):
    slot_id = new_slot(client)
    response = client.post(
        f"/slots/{slot_id}/booking",
        json={"patient_id": "P2", "therapist_id": "dev-t2"},
        params={"patient_id": "P2", "therapist_id": "dev-t2"},
        headers={**patient("P1"), "X-Patient-Id": "P2"},
    )
    assert response.status_code == 201
    [item] = stored(table)
    assert (item["therapist_id"], item["patient_id"]) == ("dev-t1", "P1")


# --- the patient cancels ----------------------------------------------------------------


def test_patient_cancel_frees_slot_for_rebooking(client, table):
    slot_id = new_slot(client)
    book(client, slot_id)
    response = unbook(client, slot_id)
    assert response.status_code == 200
    assert set(response.json()) == {"slot_id", "start_time", "end_time"}
    [item] = stored(table)
    assert (item["status"], item["published"], "patient_id" in item) == ("free", True, False)
    assert appointments(client) == []
    assert [slot["slot_id"] for slot in list_slots(client, patient("P2"))] == [slot_id]
    assert book(client, slot_id, patient("P2")).status_code == 201


def test_cancelling_a_slot_that_is_not_booked_gets_409(client, table):
    free = new_slot(client, at(7))
    withdrawn = new_slot(client, at(8))
    book(client, withdrawn)
    withdraw(client, withdrawn)
    before = stored(table)
    assert unbook(client, free).status_code == 409
    assert unbook(client, withdrawn).status_code == 409
    assert stored(table) == before


def test_cancelling_an_unpublished_free_slot_is_404(client, table):
    # "Not booked" would reveal that the unpublished slot exists.
    slot_id = new_slot(client, published=False)
    response = unbook(client, slot_id)
    assert (response.status_code, response.json()) == (404, NOT_FOUND)


def test_patient_cannot_cancel_a_started_booking(client, table):
    slot_id = seed(table, at(-1), status="booked", patient_id="P1")
    before = stored(table)
    assert unbook(client, slot_id).status_code == 409
    assert stored(table) == before


# --- the therapist cancels --------------------------------------------------------------


def test_therapist_cancel_blocks_booking_and_patient_sees_it(client, table):
    slot_id = new_slot(client)
    book(client, slot_id)
    response = withdraw(client, slot_id)
    assert response.status_code == 200
    assert (response.json()["status"], response.json()["patient_id"]) == ("cancelled", "P1")
    [mine] = appointments(client)
    assert (mine["slot_id"], mine["status"]) == (slot_id, "cancelled")
    assert list_slots(client, patient()) == []
    for headers in (patient(), patient("P2")):
        assert book(client, slot_id, headers).status_code == 409
    assert set_published(client, slot_id, True, therapist()).status_code == 409
