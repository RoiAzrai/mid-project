"""Langfuse tracing: one trace per summary, content masked unless switched on."""

import json
import logging

import pytest
from conftest import COGNITO_ENV
from langfuse import Langfuse
from opentelemetry.sdk.trace.export.in_memory_span_exporter import InMemorySpanExporter
from summary_fakes import (
    HEADERS,
    HOMEWORK_MARKER,
    MODEL_ID,
    NOTE_ID,
    SUMMARY,
    SUMMARY_MARKER,
    TRANSCRIPT_MARKER,
    URL,
    FakeBedrock,
    converse_response,
    exported,
    make_client,
    request_body,
    tracing_env,
)

import tracing
from main import create_app

MARKERS = (TRANSCRIPT_MARKER, SUMMARY_MARKER, HOMEWORK_MARKER)


def traced(monkeypatch, *, bedrock=None, **env):
    """One summary request with tracing on; returns the response and the exporter."""
    exporter = InMemorySpanExporter()
    settings = {**tracing_env(), **env}
    with make_client(monkeypatch, bedrock=bedrock, exporter=exporter, **settings) as client:
        response = client.post(URL, json=request_body(), headers=HEADERS)
        client.app.state.tracing.flush()
        return response, exporter


def metadata(span, key):
    """The SDK sends each metadata value as JSON, or a plain string as it is."""
    value = span.attributes[f"langfuse.observation.metadata.{key}"]
    try:
        return json.loads(value)
    except (TypeError, ValueError):
        return value


def test_trace_content_is_masked_by_default(monkeypatch):
    response, exporter = traced(monkeypatch)
    assert response.status_code == 200
    assert len(exporter.get_finished_spans()) == 1
    everything = exported(exporter)
    for marker in MARKERS:
        assert marker not in everything


def test_trace_has_the_contract_fields(monkeypatch):
    _, exporter = traced(monkeypatch)
    (span,) = exporter.get_finished_spans()
    input_chars = sum(len(turn["text"]) for turn in request_body()["transcript"])
    output_chars = len(SUMMARY["summary"]) + sum(map(len, SUMMARY["homework"]))
    assert metadata(span, "note_id") == NOTE_ID
    assert metadata(span, "prompt_version") == "summary-v1"
    assert metadata(span, "input_chars") == input_chars
    assert metadata(span, "output_chars") == output_chars
    assert metadata(span, "homework_count") == 1
    assert span.attributes["langfuse.observation.model.name"] == MODEL_ID
    # Tokens and model name are what Langfuse prices; latency is the span's own duration.
    assert '"input": 321' in span.attributes["langfuse.observation.usage_details"]
    assert '"output": 54' in span.attributes["langfuse.observation.usage_details"]
    assert span.end_time > span.start_time


def test_trace_content_is_sent_when_switched_on(monkeypatch):
    _, exporter = traced(monkeypatch, LANGFUSE_LOG_CONTENT="true")
    everything = exported(exporter)
    for marker in MARKERS:
        assert marker in everything


@pytest.mark.parametrize(
    "answer, error_type",
    [
        (RuntimeError(TRANSCRIPT_MARKER), "RuntimeError"),
        (converse_response({"summary": SUMMARY_MARKER}), "ValidationError"),
    ],
)
def test_failed_summary_is_traced_with_the_error_type_only(monkeypatch, answer, error_type):
    response, exporter = traced(monkeypatch, bedrock=FakeBedrock(answer))
    assert response.status_code == 502
    (span,) = exporter.get_finished_spans()
    assert metadata(span, "error_type") == error_type
    assert span.attributes["langfuse.observation.level"] == "ERROR"
    for marker in MARKERS:
        assert marker not in exported(exporter)


def test_trace_content_switch_refused_in_production(cognito_env, monkeypatch):
    assert COGNITO_ENV["APP_ENV"] == "production"
    monkeypatch.setenv("LANGFUSE_LOG_CONTENT", "true")
    with pytest.raises(RuntimeError, match="LANGFUSE_LOG_CONTENT"):
        create_app()


def test_production_starts_with_masked_traces(cognito_env, monkeypatch):
    monkeypatch.setenv("LANGFUSE_LOG_CONTENT", "false")
    assert create_app().state.settings.langfuse_log_content is False


@pytest.mark.parametrize("missing", ["LANGFUSE_PUBLIC_KEY", "LANGFUSE_SECRET_KEY", "LANGFUSE_HOST"])
def test_tracing_is_off_unless_all_three_settings_are_set(monkeypatch, caplog, missing):
    with caplog.at_level(logging.WARNING):
        response, exporter = traced(monkeypatch, **{missing: None})
    assert response.status_code == 200
    assert exporter.get_finished_spans() == ()
    assert "tracing is off" in caplog.text


def test_tracing_that_cannot_start_does_not_stop_the_service(monkeypatch):
    def broken(**kwargs):
        raise RuntimeError("no tracing")

    monkeypatch.setattr(tracing, "Langfuse", broken)
    response, _ = traced(monkeypatch)
    assert response.status_code == 200


@pytest.mark.parametrize("method", ["start_observation", "flush", "shutdown"])
def test_a_tracing_failure_never_fails_the_summary(monkeypatch, caplog, method):
    def broken(*args, **kwargs):
        raise RuntimeError(TRANSCRIPT_MARKER)

    monkeypatch.setattr(Langfuse, method, broken)
    response, _ = traced(monkeypatch)
    assert response.status_code == 200
    assert response.json() == SUMMARY
    assert TRANSCRIPT_MARKER not in caplog.text


def test_a_failure_while_closing_a_trace_never_fails_the_summary(monkeypatch):
    class BrokenObservation:
        def update(self, **kwargs):
            raise RuntimeError("broken")

    monkeypatch.setattr(Langfuse, "start_observation", lambda *a, **k: BrokenObservation())
    response, _ = traced(monkeypatch)
    assert response.status_code == 200
