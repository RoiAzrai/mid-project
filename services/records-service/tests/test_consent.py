"""Recording consent per appointment: who writes which flag, the upload gate and the lock."""

import pytest
from conftest import (
    APPOINTMENT,
    OTHER_APPOINTMENT,
    audio_note,
    create_patient,
    grant_both,
    patient,
    put_file,
    set_consent,
    stored_notes,
    therapist,
    upload,
)
from fastapi.testclient import TestClient

import db

SIDES = ["patient", "therapist"]
NOTHING = {"patient": False, "therapist": False, "locked": False}


def headers_of(side: str, patient_id: str) -> dict:
    return patient(patient_id) if side == "patient" else therapist()


def read_consents(client, patient_id: str, headers: dict | None = None):
    return client.get(f"/patients/{patient_id}/consents", headers=headers or therapist())


def consent_of(client, patient_id: str, appointment_id: str = APPOINTMENT) -> tuple:
    entry = read_consents(client, patient_id).json().get(appointment_id, NOTHING)
    return entry["patient"], entry["therapist"], entry["locked"]


def audio(client, patient_id: str, appointment_id: str = APPOINTMENT):
    return upload(client, patient_id, "audio", "audio/mpeg", appointment_id=appointment_id)


def finish(client, patient_id: str, note: dict):
    return client.post(
        f"/patients/{patient_id}/notes/{note['note_id']}/uploaded", headers=therapist()
    )


def uploaded_file(client, aws, patient_id: str) -> dict:
    """A recording whose file is in S3 and not yet confirmed."""
    note = audio_note(client, patient_id)
    put_file(aws, note["s3_key"])
    return note


def assert_rejected(response, aws) -> None:
    assert response.status_code == 409
    assert "upload" not in response.json()
    assert stored_notes(aws) == []


# --- the upload gate --------------------------------------------------------------------


def test_audio_upload_without_consent_is_rejected(client, aws):
    assert_rejected(audio(client, create_patient(client)), aws)


def test_audio_upload_with_only_patient_consent_is_rejected(client, aws):
    patient_id = create_patient(client)
    set_consent(client, patient_id, patient(patient_id))
    assert consent_of(client, patient_id) == (True, False, False)
    assert_rejected(audio(client, patient_id), aws)


def test_audio_upload_with_only_therapist_consent_is_rejected(client, aws):
    patient_id = create_patient(client)
    set_consent(client, patient_id, therapist())
    assert consent_of(client, patient_id) == (False, True, False)
    assert_rejected(audio(client, patient_id), aws)


def test_consent_for_one_appointment_does_not_cover_another(client, aws):
    patient_id = create_patient(client)
    grant_both(client, patient_id, OTHER_APPOINTMENT)
    assert_rejected(audio(client, patient_id), aws)


def test_two_sides_on_different_appointments_open_neither(client, aws):
    patient_id = create_patient(client)
    set_consent(client, patient_id, patient(patient_id), appointment_id=APPOINTMENT)
    set_consent(client, patient_id, therapist(), appointment_id=OTHER_APPOINTMENT)
    for appointment_id in (APPOINTMENT, OTHER_APPOINTMENT):
        assert_rejected(audio(client, patient_id, appointment_id), aws)


def test_audio_upload_with_both_consents_returns_upload_form(client, aws):
    patient_id = create_patient(client)
    grant_both(client, patient_id)
    response = audio(client, patient_id)
    assert response.status_code == 201
    body = response.json()
    assert (body["note"]["type"], body["note"]["status"]) == ("audio", "uploaded")
    assert body["upload"]["url"].startswith("https://")
    assert body["upload"]["fields"]["key"] == body["note"]["s3_key"]
    assert len(stored_notes(aws)) == 1
    assert consent_of(client, patient_id) == (True, True, False)  # a form locks nothing


def test_pdf_upload_needs_no_recording_consent(client):
    response = upload(client, create_patient(client), "pdf", "application/pdf")
    assert response.status_code == 201
    assert response.json()["upload"]["fields"]["Content-Type"] == "application/pdf"


def flip(aws, therapist_id: str, patient_id: str, side: str) -> None:
    aws.patients.update_item(
        Key={"therapist_id": therapist_id, "patient_id": patient_id},
        UpdateExpression="SET consents.#slot.#side = :no",
        ExpressionAttributeNames={"#slot": APPOINTMENT, "#side": side},
        ExpressionAttributeValues={":no": False},
    )


@pytest.mark.parametrize("side", SIDES)
def test_upload_racing_withdrawal_is_rejected(client, aws, monkeypatch, side):
    patient_id = create_patient(client)
    grant_both(client, patient_id)
    read_patient = db.Database.get_patient

    def read_then_withdraw(self, therapist_id, wanted_id):
        # The request sees both consents; the withdrawal lands before the note is written.
        stale = read_patient(self, therapist_id, wanted_id)
        flip(aws, therapist_id, wanted_id, side)
        return stale

    monkeypatch.setattr(db.Database, "get_patient", read_then_withdraw)
    assert_rejected(audio(client, patient_id), aws)


def cancel_transaction(client, monkeypatch, *codes: str) -> None:
    """Makes a consent transaction fail with one cancellation reason per item."""
    database = client.app.state.db

    def cancelled(**kwargs):
        raise database.client.exceptions.TransactionCanceledException(
            {
                "Error": {"Code": "TransactionCanceledException", "Message": "cancelled"},
                "CancellationReasons": [{"Code": code} for code in codes],
            },
            "TransactWriteItems",
        )

    monkeypatch.setattr(database.client, "transact_write_items", cancelled)


@pytest.mark.parametrize(
    "codes",
    [("TransactionConflict", "None"), ("None", "TransactionConflict"), ("TransactionConflict",) * 2],
)
def test_audio_upload_transaction_conflict_returns_409(client, aws, monkeypatch, codes):
    patient_id = create_patient(client)
    grant_both(client, patient_id)
    cancel_transaction(client, monkeypatch, *codes)
    response = audio(client, patient_id)
    assert_rejected(response, aws)
    # Both sides did consent, so the answer must not claim otherwise.
    assert "consent is required" not in response.json()["detail"]


@pytest.mark.parametrize(
    "codes",
    [
        ("ValidationError", "None"),
        ("None", "ThrottlingError"),
        ("TransactionConflict", "ThrottlingError"),
        ("None", "ConditionalCheckFailed"),
        ("None", "None"),
    ],
)
def test_other_transaction_cancellation_stays_500(client, aws, monkeypatch, codes):
    patient_id = create_patient(client)
    grant_both(client, patient_id)
    cancel_transaction(client, monkeypatch, *codes)
    unraised = TestClient(client.app, raise_server_exceptions=False)
    assert audio(unraised, patient_id).status_code == 500
    assert stored_notes(aws) == []


# --- consent ownership ------------------------------------------------------------------


def test_therapist_cannot_set_patient_consent(client):
    patient_id = create_patient(client)
    response = set_consent(client, patient_id, therapist())
    assert response.status_code == 200
    assert response.json() == {"patient": False, "therapist": True, "locked": False}


def test_patient_cannot_set_therapist_consent(client):
    patient_id = create_patient(client)
    response = set_consent(client, patient_id, patient(patient_id))
    assert response.status_code == 200
    assert response.json() == {"patient": True, "therapist": False, "locked": False}


@pytest.mark.parametrize("side", SIDES)
def test_withdrawal_changes_only_the_callers_flag_of_that_appointment(client, side):
    patient_id = create_patient(client)
    grant_both(client, patient_id)
    grant_both(client, patient_id, OTHER_APPOINTMENT)
    response = set_consent(client, patient_id, headers_of(side, patient_id), consent=False)
    assert response.status_code == 200
    assert response.json() == {"patient": True, "therapist": True, "locked": False, side: False}
    assert consent_of(client, patient_id, OTHER_APPOINTMENT) == (True, True, False)


@pytest.mark.parametrize(
    "body",
    [
        {"consent": True, "side": "patient"},
        {"consent": True, "side": "therapist"},
        {"consent": True, "patient": True},
        {"consent": True, "therapist": True},
        {"consent": True, "locked": False},
    ],
)
def test_consent_side_or_lock_in_body_is_rejected(client, body):
    patient_id = create_patient(client)
    for headers in (therapist(), patient(patient_id)):
        url = f"/patients/{patient_id}/consents/{APPOINTMENT}"
        assert client.put(url, json=body, headers=headers).status_code == 422
    assert read_consents(client, patient_id).json() == {}


@pytest.mark.parametrize("value", ["true", "yes", 1, None])
def test_consent_must_be_a_real_boolean(client, value):
    patient_id = create_patient(client)
    response = client.put(
        f"/patients/{patient_id}/consents/{APPOINTMENT}",
        json={"consent": value},
        headers=patient(patient_id),
    )
    assert response.status_code == 422
    assert read_consents(client, patient_id).json() == {}


@pytest.mark.parametrize(
    "appointment_id",
    ["next-week", "2026-12-01", "2026-12-01T07:00:00", "2026-13-01T07:00:00Z", "x" * 300],
)
def test_consent_appointment_must_be_a_slot_id(client, aws, appointment_id):
    patient_id = create_patient(client)
    response = set_consent(client, patient_id, therapist(), appointment_id=appointment_id)
    assert response.status_code == 422
    assert "consents" not in aws.patients.scan()["Items"][0]


def test_owner_and_patient_read_the_same_consents(client):
    patient_id = create_patient(client)
    assert read_consents(client, patient_id).json() == {}
    grant_both(client, patient_id)
    set_consent(client, patient_id, therapist(), appointment_id=OTHER_APPOINTMENT)
    owner = read_consents(client, patient_id)
    own = read_consents(client, patient_id, patient(patient_id))
    assert owner.status_code == own.status_code == 200
    assert (
        owner.json()
        == own.json()
        == {
            APPOINTMENT: {"patient": True, "therapist": True, "locked": False},
            OTHER_APPOINTMENT: {"patient": False, "therapist": True, "locked": False},
        }
    )


def test_per_patient_consent_routes_are_gone(client):
    patient_id = create_patient(client)
    url = f"/patients/{patient_id}/consent"
    assert client.get(url, headers=therapist()).status_code == 404
    assert client.put(url, json={"consent": True}, headers=therapist()).status_code == 404


def test_a_consent_write_that_collides_with_a_transaction_returns_409(client, monkeypatch):
    patient_id = create_patient(client)
    database = client.app.state.db

    def collided(**kwargs):
        raise database.client.exceptions.TransactionConflictException(
            {"Error": {"Code": "TransactionConflictException", "Message": "ongoing"}}, "UpdateItem"
        )

    monkeypatch.setattr(database.client, "update_item", collided)
    assert set_consent(client, patient_id, therapist()).status_code == 409


@pytest.mark.parametrize("side", SIDES)
def test_withdrawal_blocks_new_audio_uploads_for_that_appointment(client, aws, side):
    patient_id = create_patient(client)
    grant_both(client, patient_id)
    assert set_consent(client, patient_id, headers_of(side, patient_id), False).status_code == 200
    assert_rejected(audio(client, patient_id), aws)


# --- the lock ---------------------------------------------------------------------------


def test_upload_finished_locks_the_appointment(client, aws):
    patient_id = create_patient(client)
    note = uploaded_file(client, aws, patient_id)
    grant_both(client, patient_id, OTHER_APPOINTMENT)
    assert finish(client, patient_id, note).status_code == 200
    assert consent_of(client, patient_id) == (True, True, True)
    assert consent_of(client, patient_id, OTHER_APPOINTMENT) == (True, True, False)


@pytest.mark.parametrize("side", SIDES)
def test_withdrawing_a_locked_appointment_is_rejected(client, aws, side):
    patient_id = create_patient(client)
    note = uploaded_file(client, aws, patient_id)
    finish(client, patient_id, note)
    response = set_consent(client, patient_id, headers_of(side, patient_id), consent=False)
    assert response.status_code == 409
    assert consent_of(client, patient_id) == (True, True, True)
    (item,) = stored_notes(aws)
    assert (item["status"], item.get("cleanup_pending")) == ("transcribing", None)


@pytest.mark.parametrize("side", SIDES)
def test_granting_a_locked_appointment_again_changes_nothing(client, aws, side):
    patient_id = create_patient(client)
    finish(client, patient_id, uploaded_file(client, aws, patient_id))
    response = set_consent(client, patient_id, headers_of(side, patient_id))
    assert response.status_code == 200
    assert response.json() == {"patient": True, "therapist": True, "locked": True}


@pytest.mark.parametrize("side", SIDES)
def test_lock_and_withdrawal_cannot_both_win_when_withdrawal_is_first(
    client, aws, monkeypatch, side
):
    patient_id = create_patient(client)
    note = uploaded_file(client, aws, patient_id)
    storage = client.app.state.storage
    exists = storage.exists

    def withdraw_then_check(key):
        # Between the route's reads and its transaction.
        response = set_consent(client, patient_id, headers_of(side, patient_id), consent=False)
        assert response.status_code == 200
        return exists(key)

    monkeypatch.setattr(storage, "exists", withdraw_then_check)
    assert finish(client, patient_id, note).status_code == 409
    assert consent_of(client, patient_id)[2] is False
    assert stored_notes(aws)[0]["status"] == "withdrawn"


@pytest.mark.parametrize("side", SIDES)
def test_lock_and_withdrawal_cannot_both_win_when_the_lock_is_first(
    client, aws, monkeypatch, side
):
    patient_id = create_patient(client)
    note = uploaded_file(client, aws, patient_id)
    read_patient = db.Database.get_patient

    def read_then_lock(self, therapist_id, wanted_id):
        # The withdrawal reads an unlocked appointment; the upload is confirmed before it writes.
        stale = read_patient(self, therapist_id, wanted_id)
        monkeypatch.setattr(db.Database, "get_patient", read_patient)
        assert finish(client, patient_id, note).status_code == 200
        return stale

    monkeypatch.setattr(db.Database, "get_patient", read_then_lock)
    response = set_consent(client, patient_id, headers_of(side, patient_id), consent=False)
    assert response.status_code == 409
    assert consent_of(client, patient_id) == (True, True, True)
    assert stored_notes(aws)[0]["status"] == "transcribing"


def test_upload_finished_that_moves_no_note_locks_nothing(client, aws, monkeypatch):
    patient_id = create_patient(client)
    note = uploaded_file(client, aws, patient_id)
    storage = client.app.state.storage
    exists = storage.exists

    def fail_the_note_then_check(key):
        aws.notes.put_item(Item={**stored_notes(aws)[0], "status": "failed"})
        return exists(key)

    monkeypatch.setattr(storage, "exists", fail_the_note_then_check)
    assert finish(client, patient_id, note).status_code == 409
    assert consent_of(client, patient_id) == (True, True, False)
