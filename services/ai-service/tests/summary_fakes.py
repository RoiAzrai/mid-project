"""Fakes for the summary route: no Bedrock, Langfuse or network. All content is fictional."""

import copy
import json
import uuid

from fastapi.testclient import TestClient
from opentelemetry.sdk.trace.export.in_memory_span_exporter import InMemorySpanExporter

from main import create_app

URL = "/internal/summaries"
SERVICE_SECRET = "test-only-service-secret-0123456789"
HEADERS = {"X-Service-Secret": SERVICE_SECRET}
MODEL_ID = "test.chat-model-v1:0"
NOTE_ID = "20261208T101500123456Z-0123456789abcdef"
# Marked strings, so a test can tell whether content reached a log, an error or a trace.
TRANSCRIPT_MARKER = "תמלולסודי"
SUMMARY_MARKER = "סיכוםסודי"
HOMEWORK_MARKER = "משימהסודית"
SUMMARY = {
    "summary": f"{SUMMARY_MARKER}: המטופל/ת ישנ/ה ארבע שעות בלילה.",
    "homework": [f"{HOMEWORK_MARKER}: הליכה שלוש פעמים בשבוע, בימים ראשון, שלישי וחמישי"],
}
SUMMARY_ENV = {
    "SUMMARY_SERVICE_SECRET": SERVICE_SECRET,
    "AWS_REGION": "us-east-1",
    "BEDROCK_CHAT_MODEL_ID": MODEL_ID,
}


def request_body(**overrides) -> dict:
    body = {
        "note_id": NOTE_ID,
        "transcript": [
            {"speaker": 1, "text": "איך ישנת השבוע?"},
            {"speaker": 2, "text": f"{TRANSCRIPT_MARKER}, ארבע שעות בלילה."},
        ],
    }
    body.update(overrides)
    return body


def converse_response(tool_input=SUMMARY, *, stop_reason="tool_use", name="record_session_summary"):
    return {
        "output": {
            "message": {
                "role": "assistant",
                "content": [
                    {"toolUse": {"toolUseId": "t1", "name": name, "input": copy.deepcopy(tool_input)}}
                ],
            }
        },
        "stopReason": stop_reason,
        "usage": {"inputTokens": 321, "outputTokens": 54, "totalTokens": 375},
        "metrics": {"latencyMs": 10},
    }


class FakeBedrock:
    """Stands in for the bedrock-runtime client. `answer` is a response, or an exception to raise."""

    def __init__(self, answer=None):
        self.answer = converse_response() if answer is None else answer
        self.calls: list[dict] = []

    def converse(self, **kwargs):
        self.calls.append(kwargs)
        if isinstance(self.answer, Exception):
            raise self.answer
        return self.answer


def make_client(monkeypatch, *, bedrock=None, exporter=None, **env) -> TestClient:
    """A configured app. A value of None removes a setting."""
    for key, value in {**SUMMARY_ENV, **env}.items():
        if value is None:
            monkeypatch.delenv(key, raising=False)
        else:
            monkeypatch.setenv(key, value)
    return TestClient(create_app(bedrock_client=bedrock or FakeBedrock(), span_exporter=exporter))


def tracing_env(**extra) -> dict:
    # A new public key each time: the SDK keeps one client per key. The host is unreachable.
    return {
        "LANGFUSE_PUBLIC_KEY": f"pk-test-{uuid.uuid4().hex}",
        "LANGFUSE_SECRET_KEY": "sk-test",
        "LANGFUSE_HOST": "http://127.0.0.1:9",
        **extra,
    }


def exported(exporter: InMemorySpanExporter) -> str:
    """Everything the exporter was given, as one string with Hebrew left readable."""
    parts = []
    for span in exporter.get_finished_spans():
        parts.append(span.name)
        for value in span.attributes.values():
            text = str(value)
            try:
                text = json.dumps(json.loads(text), ensure_ascii=False)
            except ValueError:
                pass
            parts.append(text)
        parts.extend(str(event.attributes) for event in span.events)
        parts.append(str(span.status.description))
    return "\n".join(parts)
