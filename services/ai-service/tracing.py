"""Langfuse: one trace per summary, brief and assistant message.

A tracing failure never fails the request. Transcript, summary, note and brief text are sent only
with LANGFUSE_LOG_CONTENT on. That includes an assistant message's trace: the messages, the reply,
every tool call with its arguments and result, and the handbook text. Off, it has metadata only.
"""

import logging

from langfuse import Langfuse
from opentelemetry.sdk.trace import TracerProvider
from opentelemetry.sdk.trace.export import SpanExporter

from assistant_graph import AssistantReport
from brief_graph import BriefReport
from brief_writer import PROMPT_VERSION as BRIEF_PROMPT_VERSION
from config import Settings
from schemas import Brief, Summary, Turn

logger = logging.getLogger(__name__)


def _warn(exc: Exception) -> None:
    # The type only: a message could quote what was being sent.
    logger.warning("Langfuse tracing failed: %s", type(exc).__name__)


class SummaryTrace:
    def __init__(self, observation, log_content: bool):
        self._observation = observation
        self._log_content = log_content

    def finish(
        self,
        usage: dict | None,
        summary: Summary | None = None,
        error_type: str | None = None,
        tool_retries: int = 0,
    ) -> None:
        if self._observation is None:
            return
        try:
            fields: dict = {}
            metadata: dict = {"tool_retries": tool_retries}
            if usage:
                fields["usage_details"] = {
                    "input": usage.get("inputTokens", 0),
                    "output": usage.get("outputTokens", 0),
                }
            if summary is not None:
                metadata["output_chars"] = len(summary.summary) + sum(map(len, summary.homework))
                metadata["homework_count"] = len(summary.homework)
                if self._log_content:
                    fields["output"] = summary.model_dump()
            if error_type is not None:
                metadata["error_type"] = error_type
                fields["level"] = "ERROR"
            self._observation.update(metadata=metadata, **fields)
            self._observation.end()
        except Exception as exc:
            _warn(exc)


def _hits(hits: list[tuple[str, float]]) -> list[dict]:
    return [{"id": chunk_id, "score": round(score, 4)} for chunk_id, score in hits]


class BriefTrace:
    def __init__(self, observation, log_content: bool):
        self._observation = observation
        self._log_content = log_content

    def finish(
        self, report: BriefReport, brief: Brief | None = None, error_type: str | None = None
    ) -> None:
        if self._observation is None:
            return
        try:
            fields: dict = {}
            metadata: dict = {
                "whole_notes": report.whole_notes,
                "retrieved_records": _hits(report.retrieved_records),
                "retrieved_handbook": _hits(report.retrieved_handbook),
                "attempts": report.attempts,
                "check_problems": report.check_problems,
                "tool_retries": report.tool_retries,
            }
            if report.input_tokens or report.output_tokens:
                fields["usage_details"] = {
                    "input": report.input_tokens,
                    "output": report.output_tokens,
                }
            if brief is not None:
                metadata["status"] = brief.status
                metadata["record_sentences"] = len(brief.record_sentences)
                metadata["suggestions"] = len(brief.suggestions)
                if self._log_content:
                    fields["output"] = brief.model_dump()
            if error_type is not None:
                metadata["error_type"] = error_type
                fields["level"] = "ERROR"
            if self._log_content and report.prompt:
                fields["input"] = report.prompt
            self._observation.update(metadata=metadata, **fields)
            self._observation.end()
        except Exception as exc:
            _warn(exc)


class AssistantTrace:
    def __init__(self, observation, prompt_version: str = "", model_id: str | None = None):
        self._observation = observation
        self._prompt_version = prompt_version
        self._model_id = model_id

    def finish(
        self, report: AssistantReport, error_type: str | None = None, error_reason: str | None = None
    ) -> None:
        if self._observation is None:
            return
        try:
            fields: dict = {}
            metadata: dict = {
                "tools": report.tools,
                "retrieved_handbook": _hits(report.retrieved_handbook),
            }
            if report.invalid_calls:
                metadata["invalid_calls"] = {
                    "count": len(report.invalid_calls),
                    "reasons": report.invalid_calls,
                }
            if report.empty_retries:
                metadata["empty_retries"] = report.empty_retries
            input_tokens, output_tokens = report.input_tokens, report.output_tokens
            brief = report.brief
            if brief is not None:
                metadata["brief"] = {
                    "prompt_version": BRIEF_PROMPT_VERSION,
                    "whole_notes": brief.whole_notes,
                    "retrieved_records": _hits(brief.retrieved_records),
                    "retrieved_handbook": _hits(brief.retrieved_handbook),
                    "attempts": brief.attempts,
                    "check_problems": brief.check_problems,
                    "tool_retries": brief.tool_retries,
                    "input_tokens": brief.input_tokens,
                    "output_tokens": brief.output_tokens,
                }
                # The same model wrote the brief, so the total gives the message's cost.
                input_tokens += brief.input_tokens
                output_tokens += brief.output_tokens
            if input_tokens or output_tokens:
                fields["usage_details"] = {"input": input_tokens, "output": output_tokens}
            content = report.content  # None unless LANGFUSE_LOG_CONTENT is on
            if content is not None:
                metadata["model_id"] = self._model_id
                metadata["tool_calls"] = content.tool_calls
                metadata["handbook_chunks"] = content.handbook_chunks
                fields["input"] = content.messages
                if content.reply is not None:
                    fields["output"] = content.reply
            if error_type is not None:
                metadata["error_type"] = error_type
                if error_reason is not None:
                    metadata["error_reason"] = error_reason
                fields["level"] = "ERROR"
            self._observation.update(metadata=metadata, **fields)
            self._set_tags(report)
        except Exception as exc:
            _warn(exc)
        finally:
            try:
                self._observation.end()
            except Exception as exc:
                _warn(exc)

    def _set_tags(self, report) -> None:
        # Trace tags: no content in them, only the names of what ran. Its own guarded step, so a
        # failure here never skips end().
        try:
            tags = ["assistant", self._prompt_version, *dict.fromkeys(report.tools)]
            self._observation._otel_span.set_attribute("langfuse.trace.tags", tags)
        except Exception as exc:
            _warn(exc)


class Tracing:
    def __init__(self, settings: Settings, span_exporter: SpanExporter | None = None):
        self._log_content = settings.langfuse_log_content
        self._client = None
        if self._log_content:
            logger.warning("Langfuse content tracing ON - synthetic data only")
        public_key = settings.langfuse_public_key
        secret_key = settings.langfuse_secret_key
        # All three, so that traces never go to a host the SDK picks by itself.
        if not (
            public_key
            and public_key.get_secret_value()
            and secret_key
            and secret_key.get_secret_value()
            and settings.langfuse_host
        ):
            logger.warning("Langfuse tracing is off: its keys or host are not set")
            return
        try:
            self._client = Langfuse(
                public_key=public_key.get_secret_value(),
                secret_key=secret_key.get_secret_value(),
                base_url=settings.langfuse_host,
                environment=settings.app_env,
                # Its own provider: only the spans made here are exported.
                tracer_provider=TracerProvider(),
                span_exporter=span_exporter,
            )
        except Exception as exc:
            _warn(exc)

    def start(
        self, note_id: str, turns: list[Turn], model_id: str | None, prompt_version: str
    ) -> SummaryTrace:
        observation = None
        if self._client is not None:
            try:
                observation = self._client.start_observation(
                    name="session-summary",
                    as_type="generation",
                    model=model_id,
                    input=[turn.model_dump() for turn in turns] if self._log_content else None,
                    metadata={
                        "note_id": note_id,
                        "prompt_version": prompt_version,
                        "input_chars": sum(len(turn.text) for turn in turns),
                    },
                )
            except Exception as exc:
                _warn(exc)
        return SummaryTrace(observation, self._log_content)

    def start_brief(self, model_id: str | None, prompt_version: str) -> BriefTrace:
        observation = None
        if self._client is not None:
            try:
                observation = self._client.start_observation(
                    name="pre-session-brief",
                    as_type="generation",
                    model=model_id,
                    metadata={"prompt_version": prompt_version},
                )
            except Exception as exc:
                _warn(exc)
        return BriefTrace(observation, self._log_content)

    def start_assistant(self, model_id: str | None, prompt_version: str) -> AssistantTrace:
        observation = None
        if self._client is not None:
            try:
                observation = self._client.start_observation(
                    name="assistant-message",
                    as_type="generation",
                    model=model_id,
                    metadata={"prompt_version": prompt_version},
                )
            except Exception as exc:
                _warn(exc)
        return AssistantTrace(observation, prompt_version, model_id)

    def flush(self) -> None:
        self._call("flush")

    def shutdown(self) -> None:
        self._call("shutdown")

    def _call(self, method: str) -> None:
        if self._client is None:
            return
        try:
            getattr(self._client, method)()
        except Exception as exc:
            _warn(exc)
