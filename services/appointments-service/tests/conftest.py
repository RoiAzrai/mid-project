import base64
import hashlib
import hmac
import io
import json
import os
import time
import urllib.error
import urllib.request
from datetime import UTC, datetime, timedelta
from pathlib import Path
from types import SimpleNamespace

import boto3
import jwt
import pytest
from cryptography.hazmat.primitives.asymmetric import rsa
from fastapi import Depends, FastAPI
from fastapi.testclient import TestClient
from moto import mock_aws

import config
from auth import Principal, require_patient_access, require_role

SETTING_KEYS = (
    "APP_ENV",
    "AUTH_MODE",
    "AUTH_ISSUER",
    "AUTH_AUDIENCE",
    "DEV_JWT_SECRET",
    "DEV_TOKEN_TTL_MINUTES",
    "AUTH_LEEWAY_SECONDS",
    "AUTH_JWKS_TIMEOUT_SECONDS",
    "AWS_REGION",
    "APPOINTMENTS_TABLE",
    "APPOINTMENTS_PATIENT_INDEX",
    "SLOT_MINUTES",
)

AWS_ENV = {
    "AWS_REGION": "us-east-1",
    "APPOINTMENTS_TABLE": "test-appointments",
    "APPOINTMENTS_PATIENT_INDEX": "test-patient-index",
}
# Fake credentials and no profile or config file: a call that escaped moto could not sign in.
FAKE_AWS_CREDENTIALS = {
    "AWS_ACCESS_KEY_ID": "testing",
    "AWS_SECRET_ACCESS_KEY": "testing",
    "AWS_SESSION_TOKEN": "testing",
    "AWS_DEFAULT_REGION": "us-east-1",
    "AWS_SHARED_CREDENTIALS_FILE": os.devnull,
    "AWS_CONFIG_FILE": os.devnull,
    "AWS_EC2_METADATA_DISABLED": "true",
}
AWS_OVERRIDES = (
    "AWS_PROFILE",
    "AWS_DEFAULT_PROFILE",
    "AWS_ENDPOINT_URL",
    "AWS_ENDPOINT_URL_DYNAMODB",
)

DEV_SECRET = "test-only-dev-secret-0123456789abcdef"
DEV_ENV = {
    **AWS_ENV,
    "APP_ENV": "dev",
    "AUTH_MODE": "dev",
    "AUTH_ISSUER": "therabrief-dev",
    "AUTH_AUDIENCE": "therabrief-dev",
    "DEV_JWT_SECRET": DEV_SECRET,
}
COGNITO_ISSUER = "https://cognito-idp.us-east-1.amazonaws.com/us-east-1_TEST"
COGNITO_ENV = {
    **AWS_ENV,
    "APP_ENV": "production",
    "AUTH_MODE": "cognito",
    "AUTH_ISSUER": COGNITO_ISSUER,
    "AUTH_AUDIENCE": "test-app-client-id",
}
KID = "test-kid-1"

# main.py builds its app at import time, and test modules import main. Give that
# import a valid dev config and no .env file. The autouse fixture below clears
# these again for every test.
config.ENV_FILE = Path(__file__).parent / "no-such.env"
os.environ.update(DEV_ENV)
os.environ.update(FAKE_AWS_CREDENTIALS)
for _name in AWS_OVERRIDES:
    os.environ.pop(_name, None)


def clear_settings_env(monkeypatch: pytest.MonkeyPatch) -> None:
    for key in SETTING_KEYS:
        monkeypatch.delenv(key, raising=False)


@pytest.fixture(autouse=True)
def isolated_settings(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    # A developer's .env or shell must never leak into tests. Every test starts from
    # a valid dev config; tests about a missing or wrong key change it themselves.
    clear_settings_env(monkeypatch)
    for key, value in DEV_ENV.items():
        monkeypatch.setenv(key, value)
    monkeypatch.setattr(config, "ENV_FILE", tmp_path / "no-such.env")


@pytest.fixture(scope="module", autouse=True)
def aws():
    """Every test runs inside moto with fake credentials. Tables come from the table fixture.

    One mock per module: a new mock for every test makes boto3 load its service models again.
    """
    with pytest.MonkeyPatch.context() as monkeypatch:
        for key, value in FAKE_AWS_CREDENTIALS.items():
            monkeypatch.setenv(key, value)
        for name in AWS_OVERRIDES:
            monkeypatch.delenv(name, raising=False)
        key_before_moto = os.environ["AWS_ACCESS_KEY_ID"]
        with mock_aws():
            yield SimpleNamespace(key_before_moto=key_before_moto)


@pytest.fixture(scope="module")
def module_table(aws):
    """The Appointments table with its patient index, created once per module that needs it."""
    dynamodb = boto3.resource("dynamodb", region_name=AWS_ENV["AWS_REGION"])
    return dynamodb.create_table(
        TableName=AWS_ENV["APPOINTMENTS_TABLE"],
        KeySchema=[
            {"AttributeName": "therapist_id", "KeyType": "HASH"},
            {"AttributeName": "start_time", "KeyType": "RANGE"},
        ],
        AttributeDefinitions=[
            {"AttributeName": name, "AttributeType": "S"}
            for name in ("therapist_id", "start_time", "patient_id")
        ],
        GlobalSecondaryIndexes=[
            {
                "IndexName": AWS_ENV["APPOINTMENTS_PATIENT_INDEX"],
                "KeySchema": [
                    {"AttributeName": "patient_id", "KeyType": "HASH"},
                    {"AttributeName": "start_time", "KeyType": "RANGE"},
                ],
                "Projection": {"ProjectionType": "ALL"},
            }
        ],
        BillingMode="PAY_PER_REQUEST",
    )


@pytest.fixture
def table(module_table):
    """The table, empty before and after the test."""
    yield module_table
    for item in module_table.scan()["Items"]:
        module_table.delete_item(
            Key={"therapist_id": item["therapist_id"], "start_time": item["start_time"]}
        )


@pytest.fixture
def cognito_env(monkeypatch: pytest.MonkeyPatch) -> None:
    clear_settings_env(monkeypatch)
    for key, value in COGNITO_ENV.items():
        monkeypatch.setenv(key, value)


def add_test_routes(app: FastAPI) -> FastAPI:
    """Routes that exist only in tests, to exercise require_role and require_patient_access."""

    @app.get("/_test/therapist-only")
    def therapist_only(
        n: int | None = None, principal: Principal = Depends(require_role("therapist"))
    ) -> dict:
        return {"ok": True, "n": n}

    @app.get("/_test/patients/{patient_id}")
    def patient_data(patient_id: str, principal: Principal = Depends(require_patient_access)) -> dict:
        return {"patient_id": patient_id}

    return app


@pytest.fixture
def client() -> TestClient:
    from main import create_app

    with TestClient(add_test_routes(create_app())) as test_client:
        yield test_client


def bearer(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


def claims(**overrides) -> dict:
    """Valid dev-mode ID token claims for a patient; pass a value of None to drop a claim."""
    now = int(time.time())
    base = {
        "iss": DEV_ENV["AUTH_ISSUER"],
        "aud": DEV_ENV["AUTH_AUDIENCE"],
        "sub": "dev-p1",
        "iat": now,
        "exp": now + 600,
        "token_use": "id",
        "cognito:groups": ["patient"],
        "custom:patient_id": "P1",
        "custom:therapist_id": "dev-t1",
    }
    base.update(overrides)
    return {k: v for k, v in base.items() if v is not None}


def dev_token(**overrides) -> str:
    return jwt.encode(claims(**overrides), DEV_SECRET, algorithm="HS256")


def _b64(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode()


def hand_made_token(header: dict, payload: dict, signing_key: bytes | None) -> str:
    """Build a JWT by hand, for algorithms PyJWT refuses to produce (none, HS256 with a PEM key)."""
    signing_input = f"{_b64(json.dumps(header).encode())}.{_b64(json.dumps(payload).encode())}"
    signature = b""
    if signing_key is not None:
        signature = hmac.new(signing_key, signing_input.encode(), hashlib.sha256).digest()
    return f"{signing_input}.{_b64(signature)}"


@pytest.fixture(scope="session")
def rsa_key():
    return rsa.generate_private_key(public_exponent=65537, key_size=2048)


class FakeJwks:
    """Replaces the network for PyJWKClient.

    jwks is what the endpoint answers: a JSON value, raw bytes, an int HTTP error status,
    or None for an endpoint that cannot be reached.
    """

    def __init__(self, jwks):
        self.jwks = jwks
        self.requests: list[tuple[str, float]] = []

    def build_opener(self, *handlers):
        return self

    def open(self, request, timeout):
        self.requests.append((request.full_url, timeout))
        if self.jwks is None:
            raise urllib.error.URLError("unreachable")
        if isinstance(self.jwks, int):
            raise urllib.error.HTTPError(request.full_url, self.jwks, "error", {}, None)
        if isinstance(self.jwks, bytes):
            return io.BytesIO(self.jwks)
        return io.BytesIO(json.dumps(self.jwks).encode())


@pytest.fixture
def fake_jwks(rsa_key, monkeypatch: pytest.MonkeyPatch) -> FakeJwks:
    jwk = jwt.algorithms.RSAAlgorithm.to_jwk(rsa_key.public_key(), as_dict=True)
    fake = FakeJwks({"keys": [{**jwk, "kid": KID, "alg": "RS256", "use": "sig"}]})
    fake.public_jwk = jwk  # the test key without kid, alg or use
    monkeypatch.setattr(urllib.request, "build_opener", fake.build_opener)
    return fake


@pytest.fixture
def cognito_client(cognito_env, fake_jwks) -> TestClient:
    from main import create_app

    with TestClient(add_test_routes(create_app())) as test_client:
        yield test_client


def cognito_claims(**overrides) -> dict:
    return claims(**{"iss": COGNITO_ENV["AUTH_ISSUER"], "aud": COGNITO_ENV["AUTH_AUDIENCE"], **overrides})


def cognito_token(rsa_key, kid: str = KID, **overrides) -> str:
    return jwt.encode(cognito_claims(**overrides), rsa_key, algorithm="RS256", headers={"kid": kid})


# --- appointments-service helpers -------------------------------------------------------


def therapist(therapist_id: str = "dev-t1") -> dict[str, str]:
    return bearer(
        dev_token(
            sub=therapist_id,
            **{"cognito:groups": ["therapist"], "custom:patient_id": None, "custom:therapist_id": None},
        )
    )


def patient(patient_id: str = "P1", therapist_id: str = "dev-t1") -> dict[str, str]:
    return bearer(
        dev_token(
            sub=f"user-{patient_id}",
            **{"custom:patient_id": patient_id, "custom:therapist_id": therapist_id},
        )
    )


def utc_text(moment: datetime) -> str:
    return moment.strftime("%Y-%m-%dT%H:%M:%SZ")


def at(days: int, hour: int = 7, minute: int = 0) -> str:
    """A slot id this many days from today (negative: in the past)."""
    day = datetime.now(UTC) + timedelta(days=days)
    return utc_text(day.replace(hour=hour, minute=minute, second=0))


def publish_slot(client: TestClient, start: str, therapist_id: str = "dev-t1", published: bool = True):
    return client.post(
        "/slots",
        json={"start_time": start, "published": published},
        headers=therapist(therapist_id),
    )


def new_slot(client: TestClient, start: str | None = None, **kwargs) -> str:
    response = publish_slot(client, start or at(7), **kwargs)
    assert response.status_code == 201, response.text
    return response.json()["slot_id"]


def set_published(client: TestClient, slot_id: str, published: bool, headers: dict | None = None):
    return client.put(
        f"/slots/{slot_id}/publish", json={"published": published}, headers=headers or therapist()
    )


def withdraw(client: TestClient, slot_id: str, headers: dict | None = None):
    return client.post(f"/slots/{slot_id}/cancel", headers=headers or therapist())


def book(client: TestClient, slot_id: str, headers: dict | None = None):
    return client.post(f"/slots/{slot_id}/booking", headers=headers or patient())


def unbook(client: TestClient, slot_id: str, headers: dict | None = None):
    return client.delete(f"/slots/{slot_id}/booking", headers=headers or patient())


def list_slots(client: TestClient, headers: dict, **params) -> list[dict]:
    response = client.get("/slots", params=params, headers=headers)
    assert response.status_code == 200, response.text
    return response.json()


def appointments(client: TestClient, patient_id: str = "P1", headers: dict | None = None) -> list[dict]:
    response = client.get(
        f"/patients/{patient_id}/appointments", headers=headers or patient(patient_id)
    )
    assert response.status_code == 200, response.text
    return response.json()


def seed(table, start: str, therapist_id: str = "dev-t1", **attributes) -> str:
    """Writes a slot directly, for states the API cannot create (a slot that has started)."""
    item = {
        "therapist_id": therapist_id,
        "start_time": start,
        "end_time": start,
        "status": "free",
        "published": True,
        "created_at": start,
        "updated_at": start,
        **attributes,
    }
    table.put_item(Item=item)
    return start


def stored(table) -> list[dict]:
    return sorted(table.scan()["Items"], key=lambda i: (i["therapist_id"], i["start_time"]))
