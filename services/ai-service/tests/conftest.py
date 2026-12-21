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

import jwt
import pytest
from cryptography.hazmat.primitives.asymmetric import rsa
from fastapi import Depends, FastAPI
from fastapi.testclient import TestClient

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
    "SUMMARY_SERVICE_SECRET",
    "AWS_REGION",
    "BEDROCK_CHAT_MODEL_ID",
    "BEDROCK_TIMEOUT_SECONDS",
    "SUMMARY_MAX_TOKENS",
    "SUMMARY_TEMPERATURE",
    "SUMMARY_MAX_TRANSCRIPT_CHARS",
    "LANGFUSE_PUBLIC_KEY",
    "LANGFUSE_SECRET_KEY",
    "LANGFUSE_HOST",
    "LANGFUSE_LOG_CONTENT",
    "RECORDS_URL",
    "APPOINTMENTS_URL",
    "APP_TIME_ZONE",
    "SERVICE_TIMEOUT_SECONDS",
    "SERVICE_MAX_TRIES",
    "BEDROCK_EMBEDDING_MODEL_ID",
    "RAG_STORE",
    "DATABASE_URL",
    "DATABASE_STATEMENT_TIMEOUT_MS",
    "RAG_HASH_KEY",
    "EMBEDDING_DIMENSIONS",
    "RAG_CHUNK_CHARS",
    "RAG_CHUNK_OVERLAP_CHARS",
    "RAG_RECORDS_TOP_K",
    "RAG_HANDBOOK_TOP_K",
    "RAG_MIN_SIMILARITY",
    "BRIEF_MAX_TOKENS",
    "BRIEF_TEMPERATURE",
    "BRIEF_RECORDS_MAX_CHARS",
    "BRIEF_NEWEST_NOTES",
    "ASSISTANT_MAX_TOKENS",
    "ASSISTANT_TEMPERATURE",
    "ASSISTANT_MAX_TOOL_ROUNDS",
    "ASSISTANT_MAX_MESSAGES",
    "ASSISTANT_NEXT_APPOINTMENT_DAYS",
    "ASSISTANT_SOURCES_MAX_ITEMS",
    "ASSISTANT_SOURCE_DESCRIPTION_CHARS",
    "ASSISTANT_SUMMARY_MAX_CHARS",
    "ASSISTANT_ACTIONS_TABLE",
    "ASSISTANT_PROPOSAL_TTL_SECONDS",
)

DEV_SECRET = "test-only-dev-secret-0123456789abcdef"
# The key of the chunk hash in tests. Made up for tests; no real key is in the repo.
TEST_HASH_KEY = "test-only-hash-key-0123456789abcdef-0123"
DEV_ENV = {
    "APP_ENV": "dev",
    "AUTH_MODE": "dev",
    "AUTH_ISSUER": "therabrief-dev",
    "AUTH_AUDIENCE": "therabrief-dev",
    "DEV_JWT_SECRET": DEV_SECRET,
    "RAG_STORE": "memory",
    "RAG_HASH_KEY": TEST_HASH_KEY,
    # The fake embeddings of the tests have 3 numbers, not Titan's 1024.
    "EMBEDDING_DIMENSIONS": "3",
}
COGNITO_ISSUER = "https://cognito-idp.us-east-1.amazonaws.com/us-east-1_TEST"
COGNITO_ENV = {
    "APP_ENV": "production",
    "AUTH_MODE": "cognito",
    "AUTH_ISSUER": COGNITO_ISSUER,
    "AUTH_AUDIENCE": "test-app-client-id",
    "RAG_STORE": "memory",
}
KID = "test-kid-1"
# scripts/local/env.sh points AWS clients at a local moto. Tests never inherit that.
AWS_ENDPOINT_OVERRIDES = (
    "AWS_ENDPOINT_URL",
    "AWS_ENDPOINT_URL_DYNAMODB",
    "AWS_ENDPOINT_URL_S3",
    "AWS_ENDPOINT_URL_BEDROCK_RUNTIME",
)

# The Langfuse SDK reads these itself, past config.py.
LANGFUSE_SDK_ENV = ("LANGFUSE_BASE_URL", "LANGFUSE_TRACING_ENABLED", "LANGFUSE_DEBUG", "LANGFUSE_SAMPLE_RATE")
# No test reads a developer's AWS files or reaches the instance metadata service.
FAKE_AWS_ENV = {
    "AWS_ACCESS_KEY_ID": "testing",
    "AWS_SECRET_ACCESS_KEY": "testing",
    "AWS_SESSION_TOKEN": "testing",
    "AWS_SHARED_CREDENTIALS_FILE": "/nonexistent",
    "AWS_CONFIG_FILE": "/nonexistent",
    "AWS_EC2_METADATA_DISABLED": "true",
}

# main.py builds its app at import time, and test modules import main. Give that
# import a valid dev config and no .env file. The autouse fixture below clears
# these again for every test.
config.ENV_FILE = Path(__file__).parent / "no-such.env"
os.environ.update(DEV_ENV)
for _name in AWS_ENDPOINT_OVERRIDES:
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
    for name in (*AWS_ENDPOINT_OVERRIDES, *LANGFUSE_SDK_ENV, "AWS_PROFILE"):
        monkeypatch.delenv(name, raising=False)
    for name, value in FAKE_AWS_ENV.items():
        monkeypatch.setenv(name, value)
    monkeypatch.setattr(config, "ENV_FILE", tmp_path / "no-such.env")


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
