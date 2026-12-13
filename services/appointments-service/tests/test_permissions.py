"""Who may call what. Identity comes only from the token."""

import pytest
from conftest import (
    appointments,
    at,
    bearer,
    book,
    dev_token,
    list_slots,
    new_slot,
    patient,
    set_published,
    stored,
    therapist,
    unbook,
    withdraw,
)

import main

FORBIDDEN = {"detail": "Forbidden"}
NOT_FOUND = {"detail": "Slot not found"}
PUBLIC = {("GET", "/health")}

# A valid body per route, so only the permission check can refuse the call.
BODIES = {
    ("GET", "/me"): None,
    ("POST", "/slots"): {"start_time": "2999-01-01T07:00:00Z"},
    ("GET", "/slots"): None,
    ("PUT", "/slots/{slot_id}/publish"): {"published": False},
    ("POST", "/slots/{slot_id}/cancel"): None,
    ("POST", "/slots/{slot_id}/booking"): None,
    ("DELETE", "/slots/{slot_id}/booking"): None,
    ("GET", "/patients/{patient_id}/appointments"): None,
    ("GET", "/therapist/patients/{patient_id}/appointments"): None,
}
THERAPIST_ROUTES = [
    ("POST", "/slots"),
    ("PUT", "/slots/{slot_id}/publish"),
    ("POST", "/slots/{slot_id}/cancel"),
    ("GET", "/therapist/patients/{patient_id}/appointments"),
]
PATIENT_ROUTES = [
    ("POST", "/slots/{slot_id}/booking"),
    ("DELETE", "/slots/{slot_id}/booking"),
    ("GET", "/patients/{patient_id}/appointments"),
]


def app_routes() -> set[tuple[str, str]]:
    return {
        (method.upper(), path)
        for path, operations in main.app.openapi()["paths"].items()
        for method in operations
    }


def call(client, route, slot_id: str, headers=None, body="default", patient_id: str = "P1"):
    method, template = route
    path = template.format(slot_id=slot_id, patient_id=patient_id)
    json = BODIES[route] if body == "default" else body
    return client.request(method, path, json=json, headers=headers or {})


def test_every_non_public_route_requires_token(client):
    routes = app_routes()
    assert PUBLIC < routes
    assert routes - PUBLIC == set(BODIES)
    for route in BODIES:
        for headers in ({}, {"Authorization": "Bearer garbage"}):
            assert call(client, route, at(7), headers=headers).status_code == 401, route
        # Auth runs before validation: a well-formed but invalid body changes nothing.
        assert call(client, route, at(7), body={"nonsense": 1}).status_code == 401, route


@pytest.mark.parametrize("claim", ["custom:patient_id", "custom:therapist_id"])
@pytest.mark.parametrize("value", [None, ""])
def test_patient_token_with_missing_ids_gets_403_on_every_route(client, table, claim, value):
    slot_id = new_slot(client)
    before = stored(table)
    headers = bearer(dev_token(**{claim: value}))
    for route in BODIES:
        response = call(client, route, slot_id, headers=headers)
        assert (response.status_code, response.json()) == (403, FORBIDDEN), route
    assert stored(table) == before


def test_patient_cannot_publish_or_withdraw_403(client, table):
    slot_id = new_slot(client)
    before = stored(table)
    for route in THERAPIST_ROUTES:
        for body in ("default", {"nonsense": 1}):
            response = call(client, route, slot_id, headers=patient(), body=body)
            assert (response.status_code, response.json()) == (403, FORBIDDEN), route
    assert stored(table) == before


def test_therapist_cannot_book_or_unbook_403(client, table):
    free = new_slot(client, at(7))
    booked = new_slot(client, at(8))
    book(client, booked)
    before = stored(table)
    for route in PATIENT_ROUTES:
        for slot_id in (free, booked):
            response = call(client, route, slot_id, headers=therapist())
            assert (response.status_code, response.json()) == (403, FORBIDDEN), route
    assert stored(table) == before


def test_patient_cannot_cancel_another_patients_booking_403(client, table):
    slot_id = new_slot(client)
    book(client, slot_id)
    withdrawn = new_slot(client, at(8))
    book(client, withdrawn)
    withdraw(client, withdrawn)
    before = stored(table)
    for target in (slot_id, withdrawn):
        response = unbook(client, target, patient("P2"))
        assert (response.status_code, response.json()) == (403, FORBIDDEN)
    assert stored(table) == before


def test_patient_cannot_read_another_patients_appointments_403(client, table):
    book(client, new_slot(client), patient("P2"))
    for headers in (patient("P1"), patient("P1", "dev-t2")):
        response = client.get(
            "/patients/P2/appointments", params={"patient_id": "P1"}, headers=headers
        )
        assert (response.status_code, response.json()) == (403, FORBIDDEN)


def test_patient_cannot_book_other_therapists_slot(client, table):
    foreign = new_slot(client, therapist_id="dev-t2")
    before = stored(table)
    for response in (book(client, foreign), unbook(client, foreign)):
        assert (response.status_code, response.json()) == (404, NOT_FOUND)
    assert response.content == book(client, at(30)).content
    assert stored(table) == before


def test_therapist_cannot_change_other_therapists_slot(client, table):
    slot_id = new_slot(client)
    before = stored(table)
    other = therapist("dev-t2")
    for response in (set_published(client, slot_id, False, other), withdraw(client, slot_id, other)):
        assert (response.status_code, response.json()) == (404, NOT_FOUND)
    assert list_slots(client, other) == []
    assert stored(table) == before


def test_same_patient_token_can_list_book_and_cancel(client, table):
    # The M6 agent forwards the patient's Authorization header unchanged: no service secret.
    slot_id = new_slot(client)
    headers = patient()
    assert [slot["slot_id"] for slot in list_slots(client, headers)] == [slot_id]
    assert book(client, slot_id, headers).status_code == 201
    assert [item["slot_id"] for item in appointments(client, "P1", headers)] == [slot_id]
    assert unbook(client, slot_id, headers).status_code == 200
    assert appointments(client, "P1", headers) == []
