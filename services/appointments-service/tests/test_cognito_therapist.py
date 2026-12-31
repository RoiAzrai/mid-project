"""AUTH_MODE=cognito: a therapist's slots are keyed by custom:therapist_id, never by sub."""

import pytest
from conftest import at, bearer, cognito_token, stored

SUB_A = "0a1b2c3d-0000-4000-8000-00000000000a"
SUB_B = "0a1b2c3d-0000-4000-8000-00000000000b"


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


def new_slot(client, headers) -> str:
    response = client.post("/slots", json={"start_time": at(7), "published": True}, headers=headers)
    assert response.status_code == 201, response.text
    return response.json()["slot_id"]


def test_a_slot_is_stored_under_the_therapist_id_and_their_patient_sees_it(
    table, cognito_client, as_therapist, rsa_key
):
    slot_id = new_slot(cognito_client, as_therapist("dev-t1"))
    assert [item["therapist_id"] for item in stored(table)] == ["dev-t1"]
    patient = bearer(cognito_token(rsa_key))  # P1 of dev-t1
    assert [s["slot_id"] for s in cognito_client.get("/slots", headers=patient).json()] == [slot_id]


def test_two_cognito_therapists_cannot_see_or_change_each_others_slots(
    table, cognito_client, as_therapist
):
    first, second = as_therapist("dev-t1", SUB_A), as_therapist("dev-t2", SUB_B)
    slot_id = new_slot(cognito_client, first)

    assert cognito_client.get("/slots", headers=second).json() == []
    publish = cognito_client.put(f"/slots/{slot_id}/publish", json={"published": False}, headers=second)
    assert publish.status_code == 404
    assert cognito_client.post(f"/slots/{slot_id}/cancel", headers=second).status_code == 404
    [slot] = cognito_client.get("/slots", headers=first).json()
    assert (slot["published"], slot["status"]) == (True, "free")


@pytest.mark.parametrize("therapist_id", [None, ""])
def test_a_cognito_therapist_without_the_claim_gets_403_and_writes_nothing(
    table, cognito_client, as_therapist, therapist_id
):
    headers = as_therapist(therapist_id)
    assert cognito_client.get("/slots", headers=headers).status_code == 403
    response = cognito_client.post("/slots", json={"start_time": at(7)}, headers=headers)
    assert response.status_code == 403
    assert stored(table) == []
