"""A fake records-service and Bedrock behind the real app, for the brief route. All fictional."""

import io
import json

import httpx
import jwt
from brief_fakes import BRIEF_ENV, FakeModel
from conftest import bearer, dev_token
from fastapi.testclient import TestClient
from rag_fakes import SLEEP, FakeEmbedder, note

from main import create_app

PATIENT = "P1"
URL = f"/patients/{PATIENT}/brief"
OWNER = "dev-t1"
NOTE_ID = note().note_id
EMBEDDING_MODEL_ID = "test.embedding-model-v1:0"
# Marked strings, so a test can tell whether they reached a log, an error or a trace.
NAME_MARKER = "שםבדויסודי"
NOTE_MARKER = "רשומהסודית"
MODEL_MARKER = "תקצירסודי"
NOTE_TEXT = f"{SLEEP} {NOTE_MARKER}"
API_ENV = {
    **BRIEF_ENV,
    "BEDROCK_EMBEDDING_MODEL_ID": EMBEDDING_MODEL_ID,
    "RECORDS_URL": "http://records.test",
}


def therapist_token(sub: str = OWNER) -> str:
    return dev_token(**{"sub": sub, "cognito:groups": ["therapist"]})


def therapist(sub: str = OWNER) -> dict[str, str]:
    return bearer(therapist_token(sub))


class FakeBedrockRuntime(FakeModel):
    """Converse for the writer and InvokeModel for the embedder."""

    def __init__(self, *answers):
        super().__init__(*answers)
        self.embedder = FakeEmbedder()

    def invoke_model(self, *, modelId, body):
        vector = self.embedder.embed(json.loads(body)["inputText"])
        return {"body": io.BytesIO(json.dumps({"embedding": vector}).encode())}


class RecordsService:
    """records-service as ai-service sees it: only OWNER's token reaches the patient.

    `fail` maps "GET patient", "GET notes" or "PUT brief" to a status or an exception.
    """

    def __init__(self, notes: list | None = None, fail: dict | None = None):
        self.notes = [note(text=NOTE_TEXT)] if notes is None else notes
        self.fail = fail or {}
        self.calls: list[tuple[str, str]] = []  # ("GET notes", Authorization header)
        self.saved: list[dict] = []
        self.transport = httpx.MockTransport(self._handle)

    def _handle(self, request: httpx.Request) -> httpx.Response:
        suffix = request.url.path.removeprefix(f"/patients/{PATIENT}").strip("/")
        call = f"{request.method} {suffix or 'patient'}"
        authorization = request.headers.get("authorization", "")
        self.calls.append((call, authorization))
        outcome = self.fail.get(call)
        if isinstance(outcome, Exception):
            raise outcome
        if outcome is not None:
            return httpx.Response(outcome, json={"detail": f"upstream {NOTE_MARKER}"})
        claims = jwt.decode(
            authorization.removeprefix("Bearer "), options={"verify_signature": False}
        )
        if claims["sub"] != OWNER:
            return httpx.Response(403, json={"detail": "Forbidden"})
        if call == "GET patient":
            body = {"patient_id": PATIENT, "display_name": NAME_MARKER, "focus_topics": []}
            return httpx.Response(200, json=body)
        if call == "GET notes":
            return httpx.Response(200, json=[item.model_dump() for item in self.notes])
        self.saved.append(json.loads(request.content))
        return httpx.Response(200, content=request.content)


def make_api(monkeypatch, *, bedrock=None, records=None, exporter=None, **env) -> TestClient:
    """A configured app. A value of None removes a setting."""
    for key, value in {**API_ENV, **env}.items():
        if value is None:
            monkeypatch.delenv(key, raising=False)
        else:
            monkeypatch.setenv(key, value)
    return TestClient(
        create_app(
            bedrock_client=bedrock or FakeBedrockRuntime(),
            span_exporter=exporter,
            records_transport=(records or RecordsService()).transport,
        )
    )
