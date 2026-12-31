"""AUTH_MODE=cognito: a therapist's data is keyed by custom:therapist_id, never by sub."""

import pytest
from conftest import PROFILE, bearer, cognito_token

SUB_A = "0a1b2c3d-0000-4000-8000-00000000000a"
SUB_B = "0a1b2c3d-0000-4000-8000-00000000000b"
NOTE = {"text": "synthetic note", "appointment_id": "2026-11-24T07:00:00Z"}
CLINIC_FILE = {"name": "a.md", "title": "T", "version": "1", "content_type": "text/markdown"}


@pytest.fixture
def as_therapist(rsa_key):
    def headers(therapist_id: str | None, sub: str = SUB_A) -> dict[str, str]:
        claims = {
            "sub": sub,
            "cognito:groups": ["therapist"],
            "custom:patient_id": None,
            "custom:therapist_id": therapist_id,
        }
        return bearer(cognito_token(rsa_key, **claims))

    return headers


def new_patient(client, headers) -> str:
    response = client.post("/patients", json=PROFILE, headers=headers)
    assert response.status_code == 201, response.text
    return response.json()["patient_id"]


def test_a_patient_is_stored_under_the_therapist_id_not_the_sub(cognito_client, as_therapist, aws):
    new_patient(cognito_client, as_therapist("dev-t1"))
    assert [item["therapist_id"] for item in aws.patients.scan()["Items"]] == ["dev-t1"]


def test_two_cognito_therapists_cannot_see_each_others_patients_or_notes(cognito_client, as_therapist):
    first, second = as_therapist("dev-t1", SUB_A), as_therapist("dev-t2", SUB_B)
    patient_id = new_patient(cognito_client, first)
    assert cognito_client.post(f"/patients/{patient_id}/notes", json=NOTE, headers=first).status_code == 201

    assert cognito_client.get("/patients", headers=second).json() == []
    for path in (f"/patients/{patient_id}", f"/patients/{patient_id}/notes"):
        assert cognito_client.get(path, headers=second).status_code == 403
        assert cognito_client.get(path, headers=first).status_code == 200
    response = cognito_client.post(f"/patients/{patient_id}/notes", json=NOTE, headers=second)
    assert response.status_code == 403


def test_a_sub_equal_to_another_therapist_id_gives_no_access(cognito_client, as_therapist):
    patient_id = new_patient(cognito_client, as_therapist("dev-t1", SUB_A))
    impostor = as_therapist("dev-t2", "dev-t1")
    assert cognito_client.get(f"/patients/{patient_id}", headers=impostor).status_code == 403


@pytest.mark.parametrize("therapist_id", [None, ""])
def test_a_cognito_therapist_without_the_claim_gets_403_and_writes_nothing(
    cognito_client, as_therapist, aws, therapist_id
):
    headers = as_therapist(therapist_id)
    assert cognito_client.get("/patients", headers=headers).status_code == 403
    assert cognito_client.post("/patients", json=PROFILE, headers=headers).status_code == 403
    assert cognito_client.post("/clinic/files", json=CLINIC_FILE, headers=headers).status_code == 403
    assert aws.patients.scan()["Items"] == []


def test_a_clinic_upload_is_signed_with_the_therapist_id_not_the_sub(cognito_client, as_therapist):
    response = cognito_client.post("/clinic/files", json=CLINIC_FILE, headers=as_therapist("dev-t1"))
    assert response.status_code == 201, response.text
    assert response.json()["upload"]["fields"]["x-amz-meta-uploaded-by"] == "dev-t1"
