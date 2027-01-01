import base64
import hashlib
import hmac
import io
import json
import os
import time
import urllib.error
import urllib.request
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
    "COGNITO_TIMEOUT_SECONDS",
    "COGNITO_ACCESS_KEY_ID",
    "COGNITO_SECRET_ACCESS_KEY",
    "AWS_REGION",
    "PATIENTS_TABLE",
    "NOTES_TABLE",
    "FILES_BUCKET",
    "UPLOAD_URL_TTL_SECONDS",
    "MAX_PDF_BYTES",
    "MAX_AUDIO_BYTES",
    "DOWNLOAD_URL_TTL_SECONDS",
    "HANDBOOK_SERVICE_SECRET",
    "HANDBOOK_TIMEOUT_SECONDS",
    "HANDBOOK_MAX_FILE_BYTES",
    "HANDBOOK_MAX_FILES",
    "AI_URL",
    "SUMMARY_SERVICE_SECRET",
    "PROCESSING_INDEX",
    "POLL_INTERVAL_SECONDS",
    "TRANSCRIBE_LANGUAGE_CODE",
    "TRANSCRIBE_MAX_SPEAKERS",
    "TRANSCRIBE_JOB_PREFIX",
    "TRANSCRIBE_TIMEOUT_MINUTES",
    "SUMMARY_TIMEOUT_SECONDS",
    "SUMMARY_MAX_TRIES",
    "SUMMARY_LEASE_SECONDS",
)

AWS_ENV = {
    "AWS_REGION": "us-east-1",
    "PATIENTS_TABLE": "test-patients",
    "NOTES_TABLE": "test-notes",
    "FILES_BUCKET": "test-files",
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
    "AWS_ENDPOINT_URL_S3",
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
    "COGNITO_ACCESS_KEY_ID": "test-cognito-key-id",
    "COGNITO_SECRET_ACCESS_KEY": "test-cognito-key-secret",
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


@pytest.fixture(autouse=True)
def aws(monkeypatch: pytest.MonkeyPatch):
    """Every test runs inside moto with empty tables and an empty bucket."""
    for key, value in FAKE_AWS_CREDENTIALS.items():
        monkeypatch.setenv(key, value)
    for name in AWS_OVERRIDES:
        monkeypatch.delenv(name, raising=False)
    key_before_moto = os.environ["AWS_ACCESS_KEY_ID"]
    with mock_aws():
        dynamodb = boto3.resource("dynamodb", region_name=AWS_ENV["AWS_REGION"])
        # The notes table has the poller's sparse index: only items with work are in it.
        processing_index = {
            "GlobalSecondaryIndexes": [
                {
                    "IndexName": "processing-index",
                    "KeySchema": [{"AttributeName": "processing", "KeyType": "HASH"}],
                    "Projection": {"ProjectionType": "KEYS_ONLY"},
                }
            ]
        }
        for table, partition_key, sort_key, index in (
            (AWS_ENV["PATIENTS_TABLE"], "therapist_id", "patient_id", {}),
            (AWS_ENV["NOTES_TABLE"], "patient_id", "sk", processing_index),
        ):
            indexed = [{"AttributeName": "processing", "AttributeType": "S"}] if index else []
            dynamodb.create_table(
                **index,
                TableName=table,
                KeySchema=[
                    {"AttributeName": partition_key, "KeyType": "HASH"},
                    {"AttributeName": sort_key, "KeyType": "RANGE"},
                ],
                AttributeDefinitions=[
                    {"AttributeName": partition_key, "AttributeType": "S"},
                    {"AttributeName": sort_key, "AttributeType": "S"},
                    *indexed,
                ],
                BillingMode="PAY_PER_REQUEST",
            )
        s3 = boto3.client("s3", region_name=AWS_ENV["AWS_REGION"])
        s3.create_bucket(Bucket=AWS_ENV["FILES_BUCKET"])
        yield SimpleNamespace(
            patients=dynamodb.Table(AWS_ENV["PATIENTS_TABLE"]),
            notes=dynamodb.Table(AWS_ENV["NOTES_TABLE"]),
            s3=s3,
            bucket=AWS_ENV["FILES_BUCKET"],
            key_before_moto=key_before_moto,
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


# --- records-service helpers ------------------------------------------------------------


def therapist(therapist_id: str = "dev-t1") -> dict[str, str]:
    return bearer(
        dev_token(
            sub=therapist_id,
            **{"cognito:groups": ["therapist"], "custom:patient_id": None, "custom:therapist_id": None},
        )
    )


def patient(patient_id: str, therapist_id: str = "dev-t1") -> dict[str, str]:
    return bearer(
        dev_token(
            sub=f"user-{patient_id}",
            **{"custom:patient_id": patient_id, "custom:therapist_id": therapist_id},
        )
    )


PROFILE = {
    "display_name": "Fake Dana",
    "gender": "female",
    "treatment_approaches": ["CBT"],
    "focus_topics": ["sleep"],
    "index_event": "synthetic event",
}


def create_patient(client: TestClient, therapist_id: str = "dev-t1", **overrides) -> str:
    response = client.post("/patients", json={**PROFILE, **overrides}, headers=therapist(therapist_id))
    assert response.status_code == 201, response.text
    return response.json()["patient_id"]


APPOINTMENT = "2026-12-01T07:00:00Z"
OTHER_APPOINTMENT = "2026-12-08T07:00:00Z"
# The meeting a written summary is for (required since decision 49). Not APPOINTMENT, so a written
# note never shares a meeting with a recording unless a test says so.
NOTE_APPOINTMENT = "2026-11-24T07:00:00Z"


def set_consent(
    client: TestClient,
    patient_id: str,
    headers: dict,
    consent: bool = True,
    appointment_id: str = APPOINTMENT,
):
    return client.put(
        f"/patients/{patient_id}/consents/{appointment_id}",
        json={"consent": consent},
        headers=headers,
    )


def grant_both(client: TestClient, patient_id: str, appointment_id: str = APPOINTMENT) -> None:
    for headers in (patient(patient_id), therapist()):
        response = set_consent(client, patient_id, headers, appointment_id=appointment_id)
        assert response.status_code == 200, response.text


def written_note(
    client: TestClient, patient_id: str, text: str = "synthetic note", appointment_id: str = NOTE_APPOINTMENT
) -> str:
    body = {"text": text, "appointment_id": appointment_id}
    response = client.post(f"/patients/{patient_id}/notes", json=body, headers=therapist())
    assert response.status_code == 201, response.text
    return response.json()["note_id"]


def upload_body(kind: str, content_type: str, appointment_id: str = APPOINTMENT) -> dict:
    body = {"type": kind, "content_type": content_type}
    if kind == "audio":
        body["appointment_id"] = appointment_id
    return body


def upload(
    client: TestClient,
    patient_id: str,
    kind: str,
    content_type: str,
    headers: dict | None = None,
    appointment_id: str = APPOINTMENT,
):
    return client.post(
        f"/patients/{patient_id}/notes/upload",
        json=upload_body(kind, content_type, appointment_id),
        headers=headers or therapist(),
    )


def pdf_note(client: TestClient, patient_id: str) -> dict:
    response = upload(client, patient_id, "pdf", "application/pdf")
    assert response.status_code == 201, response.text
    return response.json()["note"]


def audio_note(client: TestClient, patient_id: str, appointment_id: str = APPOINTMENT) -> dict:
    grant_both(client, patient_id, appointment_id)
    response = upload(client, patient_id, "audio", "audio/mpeg", appointment_id=appointment_id)
    assert response.status_code == 201, response.text
    return response.json()["note"]


def publish(client: TestClient, patient_id: str, note_id: str, published: bool = True):
    return client.put(
        f"/patients/{patient_id}/notes/{note_id}/publish",
        json={"published": published},
        headers=therapist(),
    )


def approve(client: TestClient, patient_id: str, note_id: str):
    return client.post(f"/patients/{patient_id}/notes/{note_id}/approve", headers=therapist())


def put_file(aws, s3_key: str) -> None:
    """Stands in for the browser using the presigned form."""
    aws.s3.put_object(Bucket=aws.bucket, Key=s3_key, Body=b"%PDF-1.4 synthetic")


def stored_notes(aws) -> list[dict]:
    return aws.notes.scan()["Items"]
