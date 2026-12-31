"""AUTH_MODE=cognito in ai-service. It keys no data by the therapist itself: it refuses a therapist
without custom:therapist_id, and forwards each caller's own token to the services that do."""

import pytest
from assistant_api_fakes import URL as ASSISTANT_URL
from assistant_api_fakes import Bedrock, user
from assistant_fakes import TODAY, Services, calls, says
from brief_api_fakes import URL as BRIEF_URL
from brief_api_fakes import API_ENV
from conftest import bearer, cognito_token
from fastapi.testclient import TestClient

from main import create_app

SUB_A = "0a1b2c3d-0000-4000-8000-00000000000a"
SUB_B = "0a1b2c3d-0000-4000-8000-00000000000b"
BODY = {"messages": [user()]}


@pytest.fixture
def as_therapist(rsa_key):
    def token(therapist_id: str | None, sub: str) -> str:
        claims = {
            "sub": sub,
            "cognito:groups": ["therapist"],
            "custom:patient_id": None,
            "custom:therapist_id": therapist_id,
        }
        return cognito_token(rsa_key, **claims)

    return token


@pytest.fixture
def backend() -> Services:
    return Services()


@pytest.fixture
def bedrock() -> Bedrock:
    return Bedrock(calls(TODAY), says("אין"), calls(TODAY), says("אין"))


@pytest.fixture
def api(cognito_env, fake_jwks, monkeypatch, backend, bedrock):
    env = {**API_ENV, "APPOINTMENTS_URL": "http://appointments.test"}
    for key, value in env.items():
        monkeypatch.setenv(key, value)
    app = create_app(
        bedrock_client=bedrock,
        records_transport=backend.transport,
        appointments_transport=backend.transport,
    )
    with TestClient(app) as client:
        yield client


@pytest.mark.parametrize("therapist_id", [None, ""])
@pytest.mark.parametrize("url,body", [(ASSISTANT_URL, BODY), (BRIEF_URL, None)])
def test_a_cognito_therapist_without_the_claim_gets_403_and_nothing_is_called(
    api, as_therapist, backend, bedrock, therapist_id, url, body
):
    response = api.post(url, json=body, headers=bearer(as_therapist(therapist_id, SUB_A)))
    assert response.status_code == 403
    assert backend.requests == []
    assert bedrock.assistant.calls == [] and bedrock.calls == []


def test_each_cognito_therapists_own_token_is_what_reaches_the_services(api, as_therapist, backend):
    for therapist_id, sub in (("dev-t1", SUB_A), ("dev-t2", SUB_B)):
        token = as_therapist(therapist_id, sub)
        seen = len(backend.requests)
        assert api.post(ASSISTANT_URL, json=BODY, headers=bearer(token)).status_code == 200
        sent = backend.requests[seen:]
        assert sent
        assert {request.headers["authorization"] for request in sent} == {f"Bearer {token}"}
