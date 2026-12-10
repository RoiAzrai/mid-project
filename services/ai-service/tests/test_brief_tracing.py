"""Langfuse tracing of a brief: one trace each, ids and numbers only unless content is on."""

import json

import pytest
from botocore.exceptions import ClientError
from brief_api_fakes import (
    MODEL_MARKER,
    NAME_MARKER,
    NOTE_ID,
    NOTE_MARKER,
    URL,
    FakeBedrockRuntime,
    RecordsService,
    make_api,
    therapist,
    therapist_token,
)
from brief_fakes import BRIEF_ENV, draft, sentence, tool_response
from langfuse import Langfuse
from opentelemetry.sdk.trace.export.in_memory_span_exporter import InMemorySpanExporter
from summary_fakes import exported, tracing_env

from handbook_loader import load_handbook

BAD_ID = "מזההשהומצא"  # a source id the model made up: model text too
GOOD = draft([sentence(MODEL_MARKER, "r1")])
BAD = draft([sentence(MODEL_MARKER, "r1"), sentence("רע", BAD_ID)])


def traced(monkeypatch, *, bedrock=None, records=None, **env):
    """One brief request with tracing on; returns the response and its only span."""
    exporter = InMemorySpanExporter()
    settings = {**tracing_env(), **env}
    bedrock = bedrock or FakeBedrockRuntime(GOOD)
    with make_api(
        monkeypatch, bedrock=bedrock, records=records, exporter=exporter, **settings
    ) as client:
        response = client.post(URL, headers=therapist())
        client.app.state.tracing.flush()
    (span,) = exporter.get_finished_spans()
    return response, span, exported(exporter)


def metadata(span, key):
    value = span.attributes[f"langfuse.observation.metadata.{key}"]
    try:
        return json.loads(value)
    except (TypeError, ValueError):
        return value


def usage(span) -> dict:
    return json.loads(span.attributes["langfuse.observation.usage_details"])


@pytest.mark.parametrize("answers", [(GOOD,), (BAD,)], ids=["passed", "retried"])
def test_trace_has_no_names_or_content_by_default(monkeypatch, answers):
    response, _, everything = traced(monkeypatch, bedrock=FakeBedrockRuntime(*answers))

    assert response.status_code == 200
    handbook = load_handbook()
    for secret in (
        NAME_MARKER,
        NOTE_MARKER,
        MODEL_MARKER,
        BAD_ID,
        therapist_token(),
        *(chunk.text for chunk in handbook),
        *(chunk.section for chunk in handbook),
    ):
        assert secret not in everything


def test_retrieved_chunk_ids_are_traced(monkeypatch):
    _, span, _ = traced(monkeypatch)

    # Within the budget every note goes whole, so nothing is retrieved from the records.
    assert metadata(span, "whole_notes") == [NOTE_ID]
    assert metadata(span, "retrieved_records") == []
    handbook = metadata(span, "retrieved_handbook")
    assert handbook
    assert {hit["id"] for hit in handbook} <= {chunk.chunk_id for chunk in load_handbook()}
    assert all(hit["score"] == 1.0 for hit in handbook)


def test_trace_has_the_contract_fields(monkeypatch):
    _, span, _ = traced(monkeypatch)

    assert span.name == "pre-session-brief"
    assert span.attributes["langfuse.observation.model.name"] == BRIEF_ENV["BEDROCK_CHAT_MODEL_ID"]
    assert metadata(span, "prompt_version") == "brief-v1"
    assert metadata(span, "attempts") == 1
    assert metadata(span, "check_problems") == [0]
    assert metadata(span, "status") == "ok"
    assert metadata(span, "record_sentences") == 1
    assert metadata(span, "suggestions") == 0
    assert usage(span) == {"input": 10, "output": 5}
    assert span.end_time > span.start_time


def test_a_retry_is_traced_with_both_checks_and_the_tokens_of_both_calls(monkeypatch):
    _, span, _ = traced(monkeypatch, bedrock=FakeBedrockRuntime(BAD, GOOD))

    assert metadata(span, "attempts") == 2
    assert metadata(span, "check_problems") == [1, 0]
    assert usage(span) == {"input": 20, "output": 10}


def test_a_brief_without_a_model_call_is_traced(monkeypatch):
    _, span, _ = traced(monkeypatch, records=RecordsService(notes=[]))

    assert metadata(span, "attempts") == 0
    assert metadata(span, "check_problems") == []
    assert metadata(span, "status") == "not_enough_information"
    assert metadata(span, "retrieved_records") == []
    assert metadata(span, "whole_notes") == []
    assert "langfuse.observation.usage_details" not in span.attributes


@pytest.mark.parametrize(
    "answer,error_type,tokens",
    [
        (
            ClientError({"Error": {"Code": "X", "Message": NOTE_MARKER}}, "Converse"),
            "ClientError",
            None,
        ),
        # The model answered, so its tokens were spent.
        (
            tool_response(draft(), stop_reason="max_tokens"),
            "InvalidOutput",
            {"input": 10, "output": 5},
        ),
    ],
)
def test_a_failed_brief_is_traced_with_the_error_type_only(
    monkeypatch, answer, error_type, tokens
):
    response, span, everything = traced(monkeypatch, bedrock=FakeBedrockRuntime(answer))

    assert response.status_code == 502
    assert metadata(span, "error_type") == error_type
    assert metadata(span, "attempts") == 1
    assert span.attributes["langfuse.observation.level"] == "ERROR"
    assert (usage(span) if tokens else None) == tokens
    assert NOTE_MARKER not in everything


def test_a_refusal_by_records_is_traced_without_its_body(monkeypatch):
    records = RecordsService(fail={"GET patient": 403})

    response, span, everything = traced(monkeypatch, records=records)

    assert response.status_code == 403
    assert metadata(span, "error_type") == "RecordsError"
    assert NOTE_MARKER not in everything


def test_trace_content_is_sent_when_switched_on(monkeypatch):
    _, _, everything = traced(monkeypatch, LANGFUSE_LOG_CONTENT="true")

    assert NOTE_MARKER in everything and MODEL_MARKER in everything
    assert NAME_MARKER not in everything  # ai-service never reads the patient's name


@pytest.mark.parametrize("method", ["start_observation", "flush", "shutdown"])
def test_a_tracing_failure_never_fails_the_brief(monkeypatch, caplog, method):
    def broken(*args, **kwargs):
        raise RuntimeError(NOTE_MARKER)

    monkeypatch.setattr(Langfuse, method, broken)
    with make_api(
        monkeypatch,
        bedrock=FakeBedrockRuntime(GOOD),
        exporter=InMemorySpanExporter(),
        **tracing_env(),
    ) as client:
        response = client.post(URL, headers=therapist())
        client.app.state.tracing.flush()

    assert response.status_code == 200
    assert NOTE_MARKER not in caplog.text


def test_a_failure_while_closing_a_trace_never_fails_the_brief(monkeypatch):
    class BrokenObservation:
        def update(self, **kwargs):
            raise RuntimeError("broken")

    monkeypatch.setattr(Langfuse, "start_observation", lambda *a, **k: BrokenObservation())
    with make_api(monkeypatch, **tracing_env()) as client:
        assert client.post(URL, headers=therapist()).status_code == 200
