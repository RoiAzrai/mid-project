import pytest
from conftest import (
    APPOINTMENT,
    OTHER_APPOINTMENT,
    create_patient,
    grant_both,
    patient,
    set_consent,
    stored_notes,
    therapist,
    upload,
)
from fastapi.testclient import TestClient

import db


def consent_of(client, patient_id: str) -> tuple[bool, bool]:
    body = client.get(f"/patients/{patient_id}/consent", headers=therapist()).json()
    return body["patient"]["granted"], body["therapist"]["granted"]


def audio(client, patient_id: str, appointment_id: str = APPOINTMENT):
    return upload(client, patient_id, "audio", "audio/mpeg", appointment_id=appointment_id)


def assert_rejected(response, aws) -> None:
    assert response.status_code == 409
    assert "upload" not in response.json()
    assert stored_notes(aws) == []


# --- consent gate -----------------------------------------------------------------------


def test_audio_upload_without_consent_is_rejected(client, aws):
    assert_rejected(audio(client, create_patient(client)), aws)


def test_audio_upload_with_only_patient_consent_is_rejected(client, aws):
    patient_id = create_patient(client)
    set_consent(client, patient_id, patient(patient_id))
    assert consent_of(client, patient_id) == (True, False)
    assert_rejected(audio(client, patient_id), aws)


def test_audio_upload_with_only_therapist_consent_is_rejected(client, aws):
    patient_id = create_patient(client)
    set_consent(client, patient_id, therapist())
    assert consent_of(client, patient_id) == (False, True)
    assert_rejected(audio(client, patient_id), aws)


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


def test_pdf_upload_needs_no_recording_consent(client):
    response = upload(client, create_patient(client), "pdf", "application/pdf")
    assert response.status_code == 201
    assert response.json()["upload"]["fields"]["Content-Type"] == "application/pdf"


@pytest.mark.parametrize("side", ["patient", "therapist"])
def test_upload_racing_withdrawal_is_rejected(client, aws, monkeypatch, side):
    patient_id = create_patient(client)
    grant_both(client, patient_id)
    read_patient = db.Database.get_patient

    def read_then_withdraw(self, therapist_id, wanted_id):
        # The request sees both consents; the withdrawal lands before the note is written.
        stale = read_patient(self, therapist_id, wanted_id)
        aws.patients.update_item(
            Key={"therapist_id": therapist_id, "patient_id": wanted_id},
            UpdateExpression="SET consent.#side.granted = :no",
            ExpressionAttributeNames={"#side": side},
            ExpressionAttributeValues={":no": False},
        )
        return stale

    monkeypatch.setattr(db.Database, "get_patient", read_then_withdraw)
    assert_rejected(audio(client, patient_id), aws)


def cancel_transaction(client, monkeypatch, *codes: str) -> None:
    """Makes the audio transaction fail with one cancellation reason per item (check, put)."""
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
    assert consent_of(client, patient_id) == (False, True)
    assert response.json()["patient"] == {"granted": False, "updated_at": None}


def test_patient_cannot_set_therapist_consent(client):
    patient_id = create_patient(client)
    response = set_consent(client, patient_id, patient(patient_id))
    assert response.status_code == 200
    assert consent_of(client, patient_id) == (True, False)
    assert response.json()["therapist"] == {"granted": False, "updated_at": None}


@pytest.mark.parametrize(
    "body",
    [
        {"consent": True, "side": "patient"},
        {"consent": True, "side": "therapist"},
        {"consent": True, "patient": True},
        {"consent": True, "therapist": True},
    ],
)
def test_consent_side_in_body_is_rejected(client, body):
    patient_id = create_patient(client)
    for headers in (therapist(), patient(patient_id)):
        response = client.put(f"/patients/{patient_id}/consent", json=body, headers=headers)
        assert response.status_code == 422
    assert consent_of(client, patient_id) == (False, False)


@pytest.mark.parametrize("value", ["true", "yes", 1, None])
def test_consent_must_be_a_real_boolean(client, value):
    patient_id = create_patient(client)
    response = client.put(
        f"/patients/{patient_id}/consent", json={"consent": value}, headers=patient(patient_id)
    )
    assert response.status_code == 422
    assert consent_of(client, patient_id) == (False, False)


def test_owner_and_patient_read_the_same_consent_with_timestamps(client):
    patient_id = create_patient(client)
    grant_both(client, patient_id)
    owner = client.get(f"/patients/{patient_id}/consent", headers=therapist())
    own = client.get(f"/patients/{patient_id}/consent", headers=patient(patient_id))
    assert owner.status_code == own.status_code == 200
    assert owner.json() == own.json()
    assert owner.json()["patient"]["updated_at"] and owner.json()["therapist"]["updated_at"]


@pytest.mark.parametrize("side", ["patient", "therapist"])
def test_withdrawal_blocks_new_audio_uploads(client, aws, side):
    patient_id = create_patient(client)
    grant_both(client, patient_id)
    assert audio(client, patient_id).status_code == 201
    headers = patient(patient_id) if side == "patient" else therapist()
    withdrawn = set_consent(client, patient_id, headers, consent=False)
    assert withdrawn.status_code == 200
    assert withdrawn.json()[side]["granted"] is False
    # Another appointment, so only the missing consent can refuse it.
    assert audio(client, patient_id, OTHER_APPOINTMENT).status_code == 409
    # Only the flag is set: deleting files and drafts comes with the withdrawal effects.
    assert len(stored_notes(aws)) == 1
