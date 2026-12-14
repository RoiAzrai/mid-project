"""Langfuse tracing of an assistant message: one trace each, never any content."""

import json

import pytest
from assistant_api_fakes import THERAPIST, URL, Bedrock, make_assistant, services, user
from assistant_fakes import (
    DANA_COHEN,
    DANA_LEVI,
    TODAY,
    TOKEN,
    YOAV,
    brief_of,
    calls,
    model_response,
    handbook,
    says,
)
from botocore.exceptions import ClientError
from brief_fakes import BRIEF_ENV, draft, sentence
from langfuse import Langfuse
from opentelemetry.sdk.trace.export.in_memory_span_exporter import InMemorySpanExporter
from rag_fakes import SLEEP, note
from summary_fakes import exported, tracing_env

from handbook_loader import load_handbook

MESSAGE_MARKER = "הודעהסודית"
ANSWER_MARKER = "תשובהסודית"
BRIEF_MARKER = "תקצירסודי"
NOTE_MARKER = "רשומהסודית"
QUERY_MARKER = "שאילתהסודית"
NAME_ARGUMENT = "יואב"
WRITER = draft([sentence(BRIEF_MARKER, "r1")])
ALL_TOOLS = (
    calls(TODAY, handbook(QUERY_MARKER)),
    calls(brief_of(NAME_ARGUMENT)),
    says(ANSWER_MARKER),
)
NOTE_ID = note().note_id


def backend_with_marked_note():
    backend = services()
    backend.notes = [note(text=f"{SLEEP} {NOTE_MARKER}")]
    return backend


def traced(monkeypatch, *answers, bedrock=None, backend=None, **env):
    """One message with tracing on; returns the response, its only span and all that was sent."""
    exporter = InMemorySpanExporter()
    bedrock = bedrock or Bedrock(*(answers or ALL_TOOLS), writer=WRITER)
    with make_assistant(
        monkeypatch,
        bedrock=bedrock,
        backend=backend or backend_with_marked_note(),
        exporter=exporter,
        **{**tracing_env(), **env},
    ) as client:
        response = client.post(URL, headers=THERAPIST, json={"messages": [user(MESSAGE_MARKER)]})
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


def secrets() -> list[str]:
    chunks = load_handbook()
    return [
        MESSAGE_MARKER,
        ANSWER_MARKER,
        BRIEF_MARKER,
        NOTE_MARKER,
        QUERY_MARKER,
        NAME_ARGUMENT,
        DANA_LEVI,
        DANA_COHEN,
        YOAV,
        TOKEN,
        *(chunk.text for chunk in chunks),
        *(chunk.section for chunk in chunks),
    ]


# Switch off: metadata only, as before.
def test_trace_has_no_names_or_content(monkeypatch):
    response, span, everything = traced(monkeypatch, LANGFUSE_LOG_CONTENT="false")

    assert response.status_code == 200
    assert response.json()["patient_id"] == "P3"  # the brief was made, so there was content
    for secret in secrets():
        assert secret not in everything
    assert "langfuse.observation.input" not in span.attributes
    assert "langfuse.observation.output" not in span.attributes
    assert "tool_calls" not in everything
    assert "handbook_chunks" not in everything


# Switch on: the messages, the reply, every tool call and the handbook text are in the trace.
def test_trace_with_content_on_has_messages_reply_tool_calls_and_handbook_text(monkeypatch):
    response, span, _ = traced(monkeypatch, LANGFUSE_LOG_CONTENT="true")

    assert response.status_code == 200
    assert json.loads(span.attributes["langfuse.observation.input"]) == [
        {"role": "user", "content": MESSAGE_MARKER}
    ]
    assert span.attributes["langfuse.observation.output"] == response.json()["reply"]
    assert ANSWER_MARKER in span.attributes["langfuse.observation.output"]
    tool_calls = metadata(span, "tool_calls")
    assert [c["name"] for c in tool_calls] == [
        "todays_appointments",
        "search_handbook",
        "get_patient_brief",
    ]
    assert tool_calls[1]["arguments"] == {"query": QUERY_MARKER}
    assert tool_calls[2]["arguments"] == {"patient": NAME_ARGUMENT}
    assert tool_calls[2]["result"]["patient_name"] == YOAV  # the full result, not a summary
    assert tool_calls[0]["result"]["count"] == 1
    chunks = load_handbook()
    assert set(metadata(span, "handbook_chunks")) <= {chunk.text for chunk in chunks}
    assert metadata(span, "handbook_chunks")
    assert metadata(span, "model_id") == BRIEF_ENV["BEDROCK_CHAT_MODEL_ID"]
    assert span.attributes["langfuse.observation.model.name"] == BRIEF_ENV["BEDROCK_CHAT_MODEL_ID"]


def test_trace_with_content_on_never_has_the_token(monkeypatch):
    _, _, everything = traced(monkeypatch, LANGFUSE_LOG_CONTENT="true")
    assert TOKEN not in everything


@pytest.mark.parametrize("log_content", ["false", "true"])
def test_trace_has_tags_with_the_prompt_version_and_the_tools_used(monkeypatch, log_content):
    _, span, _ = traced(monkeypatch, LANGFUSE_LOG_CONTENT=log_content)

    assert list(span.attributes["langfuse.trace.tags"]) == [
        "assistant",
        "assistant-v15",
        "todays_appointments",
        "search_handbook",
        "get_patient_brief",
    ]


def test_a_failed_run_with_content_on_still_has_what_was_done(monkeypatch):
    _, span, _ = traced(
        monkeypatch, calls(TODAY), ClientError({"Error": {"Code": "X"}}, "Converse"),
        LANGFUSE_LOG_CONTENT="true",
    )
    assert [c["name"] for c in metadata(span, "tool_calls")] == ["todays_appointments"]
    assert span.attributes["langfuse.observation.level"] == "ERROR"


def test_startup_warns_once_when_content_tracing_is_on(monkeypatch, caplog):
    with caplog.at_level("WARNING"):
        traced(monkeypatch, LANGFUSE_LOG_CONTENT="true")
    warnings = [r for r in caplog.records if "content tracing ON" in r.getMessage()]
    assert [r.getMessage() for r in warnings] == ["Langfuse content tracing ON - synthetic data only"]


def test_startup_does_not_warn_when_content_tracing_is_off(monkeypatch, caplog):
    with caplog.at_level("WARNING"):
        traced(monkeypatch, LANGFUSE_LOG_CONTENT="false")
    assert not [r for r in caplog.records if "content tracing" in r.getMessage()]


def test_trace_has_the_contract_fields(monkeypatch):
    _, span, _ = traced(monkeypatch)

    assert span.name == "assistant-message"
    assert span.attributes["langfuse.observation.model.name"] == BRIEF_ENV["BEDROCK_CHAT_MODEL_ID"]
    assert metadata(span, "prompt_version") == "assistant-v15"
    assert metadata(span, "tools") == [
        "todays_appointments",
        "search_handbook",
        "get_patient_brief",
    ]
    # Three assistant calls and one brief writer call, 10 in and 5 out each.
    assert usage(span) == {"input": 40, "output": 20}
    assert span.end_time > span.start_time
    assert "langfuse.observation.level" not in span.attributes


def test_retrieved_chunk_ids_are_traced(monkeypatch):
    _, span, _ = traced(monkeypatch)

    ids = {chunk.chunk_id for chunk in load_handbook()}
    searched = metadata(span, "retrieved_handbook")
    assert searched and {hit["id"] for hit in searched} <= ids
    assert all(hit["score"] == 1.0 for hit in searched)
    brief = metadata(span, "brief")
    assert (brief["whole_notes"], brief["retrieved_records"]) == ([NOTE_ID], [])
    assert {hit["id"] for hit in brief["retrieved_handbook"]} <= ids
    assert brief["prompt_version"] == "brief-v1"
    assert (brief["attempts"], brief["check_problems"]) == (1, [0])
    assert (brief["input_tokens"], brief["output_tokens"]) == (10, 5)


def test_a_message_without_a_tool_is_traced(monkeypatch):
    _, span, _ = traced(monkeypatch, says("שלום"))

    assert metadata(span, "tools") == []
    assert metadata(span, "retrieved_handbook") == []
    assert "langfuse.observation.metadata.brief" not in span.attributes
    assert usage(span) == {"input": 10, "output": 5}


@pytest.mark.parametrize(
    "last,error_type,tokens",
    [
        (
            ClientError({"Error": {"Code": "X", "Message": NOTE_MARKER}}, "Converse"),
            "ClientError",
            {"input": 20, "output": 10},
        ),
        # The model answered, so its tokens were spent.
        (says(ANSWER_MARKER, "max_tokens"), "InvalidOutput", {"input": 30, "output": 15}),
    ],
)
def test_a_failed_message_keeps_what_it_did(monkeypatch, last, error_type, tokens):
    response, span, everything = traced(monkeypatch, calls(brief_of("P1")), last)

    assert response.status_code == 502
    assert metadata(span, "error_type") == error_type
    assert span.attributes["langfuse.observation.level"] == "ERROR"
    assert metadata(span, "tools") == ["get_patient_brief"]
    assert metadata(span, "brief")["attempts"] == 1
    assert usage(span) == tokens
    for secret in secrets():
        assert secret not in everything


@pytest.mark.parametrize(
    "last,reason",
    [
        (says(ANSWER_MARKER, "max_tokens"), "stop_reason:max_tokens"),
        (says("", "end_turn"), "empty_text"),
        (model_response([], "tool_use"), "no_tool_calls"),
    ],
)
def test_an_invalid_output_is_traced_with_its_reason_and_no_text(monkeypatch, last, reason):
    response, span, everything = traced(monkeypatch, last)

    assert response.status_code == 502
    assert metadata(span, "error_type") == "InvalidOutput"
    assert metadata(span, "error_reason") == reason
    assert ANSWER_MARKER not in everything
    assert "delete_everything" not in everything


def test_malformed_calls_and_empty_retries_are_traced_as_counts_without_content(monkeypatch):
    bad = ("cancel_appointment", {"patient": "ARG-SECRET"})
    response, span, everything = traced(monkeypatch, calls(bad, ("get_patient_brief", {})), says(""), says("שלום."))

    assert response.status_code == 200
    assert metadata(span, "invalid_calls") == {"count": 2, "reasons": ["unknown_tool", "bad_tool_args"]}
    assert metadata(span, "empty_retries") == 1
    assert metadata(span, "tools") == []
    assert usage(span) == {"input": 30, "output": 15}
    assert "cancel_appointment" not in everything
    assert "ARG-SECRET" not in everything


def test_other_failures_have_no_reason(monkeypatch):
    backend = services()
    backend.fail["GET /slots"] = 403

    _, span, _ = traced(monkeypatch, calls(TODAY), backend=backend)

    assert "langfuse.observation.metadata.error_reason" not in span.attributes


def test_a_failed_tool_is_traced_without_its_body(monkeypatch):
    backend = services()
    backend.fail["GET /slots"] = 403

    response, span, everything = traced(monkeypatch, calls(TODAY), backend=backend)

    assert response.status_code == 403
    assert metadata(span, "error_type") == "AppointmentsError"
    assert metadata(span, "tools") == ["todays_appointments"]
    assert YOAV not in everything  # the fake puts it in the error body


@pytest.mark.parametrize("method", ["start_observation", "flush", "shutdown"])
def test_a_tracing_failure_never_fails_the_reply(monkeypatch, caplog, method):
    def broken(*args, **kwargs):
        raise RuntimeError(NOTE_MARKER)

    monkeypatch.setattr(Langfuse, method, broken)
    with make_assistant(
        monkeypatch,
        bedrock=Bedrock(*ALL_TOOLS, writer=WRITER),
        exporter=InMemorySpanExporter(),
        **tracing_env(),
    ) as client:
        response = client.post(URL, headers=THERAPIST, json={"messages": [user()]})
        client.app.state.tracing.flush()

    assert response.status_code == 200
    assert response.json()["reply"]
    assert NOTE_MARKER not in caplog.text


def test_a_failure_while_closing_a_trace_never_fails_the_reply(monkeypatch, caplog):
    class BrokenObservation:
        def update(self, **kwargs):
            raise RuntimeError(NOTE_MARKER)

    monkeypatch.setattr(Langfuse, "start_observation", lambda *a, **k: BrokenObservation())
    with make_assistant(monkeypatch, bedrock=Bedrock(says("שלום")), **tracing_env()) as client:
        response = client.post(URL, headers=THERAPIST, json={"messages": [user()]})

    assert response.status_code == 200
    assert "Langfuse tracing failed" in caplog.text
    assert NOTE_MARKER not in caplog.text


class _Observation:
    """A trace observation that records end(); `span` is whatever the test gives it."""

    def __init__(self, span=None, has_span=True):
        self.ended = False
        if has_span:
            self._otel_span = span

    def update(self, **kwargs):
        pass

    def end(self):
        self.ended = True


class _BrokenSpan:
    def set_attribute(self, *args):
        raise RuntimeError(NOTE_MARKER)


@pytest.mark.parametrize("observation", [_Observation(has_span=False), _Observation(_BrokenSpan())])
def test_a_failure_setting_the_tags_never_fails_the_reply_and_the_trace_is_still_ended(
    monkeypatch, caplog, observation
):
    monkeypatch.setattr(Langfuse, "start_observation", lambda *a, **k: observation)
    with make_assistant(monkeypatch, bedrock=Bedrock(says("שלום")), **tracing_env()) as client:
        response = client.post(URL, headers=THERAPIST, json={"messages": [user()]})

    assert response.status_code == 200
    assert response.json()["reply"]
    assert observation.ended
    assert "Langfuse tracing failed" in caplog.text
    assert NOTE_MARKER not in caplog.text


def test_trace_of_the_new_tools_with_content_off_has_no_names_or_text(monkeypatch):
    response, span, everything = traced(
        monkeypatch,
        calls(("list_patients", {}), ("patient_overview", {"patient": NAME_ARGUMENT})),
        calls(("list_patient_sources", {"patient": NAME_ARGUMENT})),
        calls(("patient_notes_for_summary", {"patient": NAME_ARGUMENT}), ("list_clinic_files", {})),
        says(ANSWER_MARKER),
        LANGFUSE_LOG_CONTENT="false",
    )

    assert response.status_code == 200
    assert metadata(span, "tools") == [
        "list_patients",
        "patient_overview",
        "list_patient_sources",
        "patient_notes_for_summary",
        "list_clinic_files",
    ]
    for secret in secrets():
        assert secret not in everything
    assert "langfuse.observation.input" not in span.attributes
    assert "langfuse.observation.output" not in span.attributes
