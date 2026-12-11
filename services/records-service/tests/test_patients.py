import uuid

import pytest
from conftest import PROFILE, create_patient, patient, therapist


def test_therapist_creates_and_reads_a_patient(client):
    response = client.post("/patients", json=PROFILE, headers=therapist())
    assert response.status_code == 201
    created = response.json()
    assert created == {"patient_id": created["patient_id"], **PROFILE}
    read = client.get(f"/patients/{created['patient_id']}", headers=therapist())
    assert read.status_code == 200
    assert read.json() == created


def test_patient_id_is_a_server_uuid_stored_under_the_therapist(client, aws):
    patient_id = create_patient(client)
    assert str(uuid.UUID(patient_id)) == patient_id
    key = {"therapist_id": "dev-t1", "patient_id": patient_id}
    assert aws.patients.get_item(Key=key)["Item"]["display_name"] == "Fake Dana"


@pytest.mark.parametrize(
    "body",
    [
        {},
        {"display_name": ""},
        {"display_name": "Fake Noa"},  # gender is required
        {**PROFILE, "gender": "other"},
        {**PROFILE, "gender": None},
        {**PROFILE, "patient_id": "chosen-by-client"},
        {**PROFILE, "consent": {"patient": True, "therapist": True}},
        {**PROFILE, "focus_topics": "sleep"},
        {**PROFILE, "index_event": "x" * 2001},
    ],
)
def test_invalid_patient_body_returns_422(client, aws, body):
    assert client.post("/patients", json=body, headers=therapist()).status_code == 422
    assert aws.patients.scan()["Items"] == []


def test_display_name_and_gender_are_required_and_the_rest_defaults(client):
    response = client.post(
        "/patients", json={"display_name": "Fake Noa", "gender": "male"}, headers=therapist()
    )
    assert response.status_code == 201
    body = response.json()
    assert (body["gender"], body["treatment_approaches"], body["focus_topics"], body["index_event"]) == (
        "male",
        [],
        [],
        None,
    )


@pytest.mark.parametrize("gender", ["female", "male"])
def test_gender_is_stored_and_returned(client, aws, gender):
    response = client.post("/patients", json={**PROFILE, "gender": gender}, headers=therapist())
    assert response.status_code == 201
    assert response.json()["gender"] == gender
    assert client.get(f"/patients/{response.json()['patient_id']}", headers=therapist()).json()["gender"] == gender
    stored = aws.patients.scan()["Items"]
    assert [item["gender"] for item in stored] == [gender]


def test_patient_stored_before_gender_is_listed_with_null_gender(client, aws):
    # Legacy item written without a gender: the list still works and the field is null.
    aws.patients.put_item(
        Item={"therapist_id": "dev-t1", "patient_id": "legacy-1", "display_name": "Fake Old",
              "treatment_approaches": [], "focus_topics": [], "index_event": None}
    )
    listed = client.get("/patients", headers=therapist()).json()
    assert [(p["patient_id"], p["gender"]) for p in listed] == [("legacy-1", None)]


def test_patient_cannot_create_or_list_patients(client):
    patient_id = create_patient(client)
    headers = patient(patient_id)
    assert client.post("/patients", json=PROFILE, headers=headers).status_code == 403
    assert client.get("/patients", headers=headers).status_code == 403


def test_patient_list_is_complete_beyond_one_dynamodb_page(client, aws):
    # DynamoDB returns at most 1 MB per query: five 300 KB items need two pages.
    first = create_patient(client)
    item = aws.patients.get_item(Key={"therapist_id": "dev-t1", "patient_id": first})["Item"]
    ids = {first}
    for number in range(5):
        aws.patients.put_item(Item={**item, "patient_id": f"big-{number}", "index_event": "x" * 300_000})
        ids.add(f"big-{number}")
    listed = client.get("/patients", headers=therapist()).json()
    assert {patient["patient_id"] for patient in listed} == ids
