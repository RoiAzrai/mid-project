import re

import pytest
from conftest import (
    APPOINTMENT,
    approve,
    create_patient,
    patient,
    pdf_note,
    publish,
    put_file,
    therapist,
    written_note,
)

import main

FORBIDDEN = {"detail": "Forbidden"}
PUBLIC = {("GET", "/health")}


def app_routes() -> set[tuple[str, str]]:
    return {
        (method.upper(), path)
        for path, operations in main.app.openapi()["paths"].items()
        for method in operations
    }


# A valid body per route, so only the permission check can refuse the call.
BODIES = {
    ("GET", "/patients/{patient_id}"): None,
    ("GET", "/patients/{patient_id}/brief"): None,
    ("DELETE", "/patients/{patient_id}/brief"): None,
    ("PUT", "/patients/{patient_id}/brief"): {
        "status": "not_enough_information",
        "generated_at": "2026-12-08T07:00:00Z",
        "prompt_version": "brief-v1",
        "record_sentences": [],
        "suggestions": [],
    },
    ("GET", "/patients/{patient_id}/consents"): None,
    ("PUT", "/patients/{patient_id}/consents/{slot_id}"): {"consent": True},
    ("POST", "/patients/{patient_id}/notes"): {"text": "synthetic", "appointment_id": "2026-12-01T07:00:00Z"},
    ("POST", "/patients/{patient_id}/notes/upload"): {"type": "pdf", "content_type": "application/pdf"},
    ("GET", "/patients/{patient_id}/notes"): None,
    ("GET", "/patients/{patient_id}/notes/{note_id}"): None,
    ("POST", "/patients/{patient_id}/notes/{note_id}/approve"): None,
    ("PUT", "/patients/{patient_id}/notes/{note_id}/publish"): {"published": True},
    ("PATCH", "/patients/{patient_id}/notes/{note_id}"): {"text": "synthetic"},
    ("DELETE", "/patients/{patient_id}/notes/{note_id}"): None,
    ("POST", "/patients/{patient_id}/notes/{note_id}/uploaded"): None,
    ("GET", "/patients/{patient_id}/notes/{note_id}/transcript"): None,
    ("GET", "/patients/{patient_id}/notes/{note_id}/audio-url"): None,
}
PATIENT_ALLOWED = {
    ("GET", "/patients/{patient_id}/consents"),
    ("PUT", "/patients/{patient_id}/consents/{slot_id}"),
    ("GET", "/patients/{patient_id}/notes"),
}


def call(client, route, patient_id: str, note_id: str, headers=None, body="default"):
    method, template = route
    path = template.format(patient_id=patient_id, note_id=note_id, slot_id=APPOINTMENT, file=note_id)
    json = BODIES.get(route) if body == "default" else body
    return client.request(method, path, json=json, headers=headers or {})


@pytest.fixture
def owned(client, aws) -> tuple[str, str]:
    """A dev-t1 patient with one PDF note whose file exists."""
    patient_id = create_patient(client)
    note = pdf_note(client, patient_id)
    put_file(aws, note["s3_key"])
    return patient_id, note["note_id"]


def snapshot(aws) -> tuple:
    return aws.patients.scan()["Items"], aws.notes.scan()["Items"]


def test_route_table_covers_every_patient_route():
    assert {route for route in app_routes() if "{patient_id}" in route[1]} == set(BODIES)


def test_every_non_public_route_requires_token(client):
    routes = app_routes()
    assert PUBLIC < routes
    # /me, the two /patients routes, the seventeen above, the six clinic routes, and the internal
    # handbook route (it also answers 401 without a secret, checked in test_clinic.py)
    assert len(routes - PUBLIC) == 27
    for route in routes - PUBLIC:
        for headers in ({}, {"Authorization": "Bearer garbage"}):
            response = call(client, route, "p", "n", headers=headers)
            assert response.status_code == 401, route
        # Auth runs before validation: a well-formed but invalid body changes nothing.
        assert call(client, route, "p", "n", body={"nonsense": 1}).status_code == 401, route


# --- therapist isolation ----------------------------------------------------------------


def test_every_patient_route_rejects_other_therapist_403(client, aws, owned):
    before = snapshot(aws)
    for route in BODIES:
        for body in ("default", {"nonsense": 1}):
            response = call(client, route, *owned, headers=therapist("dev-t2"), body=body)
            assert (response.status_code, response.json()) == (403, FORBIDDEN), route
    assert snapshot(aws) == before


def test_unknown_and_foreign_patient_look_the_same(client, owned):
    patient_id, note_id = owned
    for route in BODIES:
        foreign = call(client, route, patient_id, note_id, headers=therapist("dev-t2"))
        for unknown_id in ("00000000-0000-0000-0000-000000000000", "x" * 2000):
            unknown = call(client, route, unknown_id, note_id, headers=therapist("dev-t2"))
            assert (unknown.status_code, unknown.content) == (foreign.status_code, foreign.content)
        assert foreign.status_code == 403


def test_patient_list_contains_only_own_patients(client):
    mine = create_patient(client)
    theirs = create_patient(client, therapist_id="dev-t2")
    for therapist_id, expected in (("dev-t1", [mine]), ("dev-t2", [theirs]), ("dev-t3", [])):
        response = client.get("/patients", headers=therapist(therapist_id))
        assert response.status_code == 200
        assert [item["patient_id"] for item in response.json()] == expected


def test_patient_token_with_wrong_therapist_id_returns_403(client, aws, owned):
    patient_id, note_id = owned
    before = snapshot(aws)
    for route in BODIES:
        response = call(client, route, patient_id, note_id, headers=patient(patient_id, "dev-t2"))
        assert response.status_code == 403, route
    assert snapshot(aws) == before


def test_note_of_another_patient_returns_404(client, aws, owned):
    patient_id, note_id = owned
    sibling = create_patient(client)
    assert client.get(f"/patients/{sibling}/notes/{note_id}", headers=therapist()).status_code == 404
    assert approve(client, sibling, note_id).status_code == 404
    assert publish(client, sibling, note_id, published=False).status_code == 404
    for action, method in (("uploaded", "POST"), ("transcript", "GET"), ("audio-url", "GET")):
        path = f"/patients/{sibling}/notes/{note_id}/{action}"
        assert client.request(method, path, headers=therapist()).status_code == 404, action
    assert len(aws.notes.scan()["Items"]) == 1


@pytest.mark.parametrize("field", ["therapist_id", "patient_id"])
def test_therapist_id_in_body_is_rejected(client, aws, owned, field):
    patient_id, note_id = owned
    before = snapshot(aws)
    with_body = {route: body for route, body in BODIES.items() if body is not None}
    with_body[("POST", "/patients")] = {"display_name": "Fake Dana", "gender": "female"}
    for route, body in with_body.items():
        response = call(
            client, route, patient_id, note_id, headers=therapist(), body={**body, field: "dev-t2"}
        )
        assert response.status_code == 422, route
    assert snapshot(aws) == before


# --- patient limits ---------------------------------------------------------------------


def test_patient_cannot_read_profile(client, owned):
    patient_id, _ = owned
    response = client.get(f"/patients/{patient_id}", headers=patient(patient_id))
    assert (response.status_code, response.json()) == (403, FORBIDDEN)


def test_patient_cannot_read_single_note(client, owned):
    patient_id, _ = owned
    note_id = written_note(client, patient_id)
    publish(client, patient_id, note_id)
    response = client.get(f"/patients/{patient_id}/notes/{note_id}", headers=patient(patient_id))
    assert (response.status_code, response.json()) == (403, FORBIDDEN)


def test_patient_cannot_write_notes(client, aws, owned):
    patient_id, note_id = owned
    before = snapshot(aws)
    writes = [route for route in BODIES if re.search("notes", route[1]) and route[0] != "GET"]
    assert len(writes) == 7
    for route in writes:
        response = call(client, route, patient_id, note_id, headers=patient(patient_id))
        assert response.status_code == 403, route
    assert snapshot(aws) == before


def test_patient_is_limited_to_consent_and_note_list(client, owned):
    patient_id, note_id = owned
    for route in BODIES:
        response = call(client, route, patient_id, note_id, headers=patient(patient_id))
        assert response.status_code == (200 if route in PATIENT_ALLOWED else 403), route


def test_patient_reading_another_patients_notes_returns_403(client, owned):
    patient_id, note_id = owned
    other = create_patient(client)
    publish(client, patient_id, written_note(client, patient_id))
    for route in BODIES:
        response = call(client, route, patient_id, note_id, headers=patient(other))
        assert (response.status_code, response.json()) == (403, FORBIDDEN), route
