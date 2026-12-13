"""The pre-session brief as a small graph. Nothing here logs.

sync → read_records → search_handbook → write → check (→ write once more) → save

read_records gives the writer every approved note whole, oldest first, while their text fits in
BRIEF_RECORDS_MAX_CHARS. Over it, the BRIEF_NEWEST_NOTES newest go whole (the newest one always),
and search fills the rest of the room with chunks of the other notes.

The check drops a sentence without a valid source, and a record sentence with a number that is
not written so in a record it cites (its text or its date).

The writer is told to cite each of the BRIEF_NEWEST_NOTES newest notes it got, and the check asks
for it. A first draft whose only problem is that is saved instead of the retry if the retry cites
fewer of them, or if the model fails on it (ModelErrorException or garbled text).

records-service decides who may read and save: every call to it carries the therapist's own
token, and the first call comes before anything in the index is read.

LangSmith tracing is forced off: its runs would carry the notes and the model's text.
"""

import os
from dataclasses import dataclass, field
from datetime import UTC, datetime
from typing import TypedDict
from zoneinfo import ZoneInfo

from botocore.exceptions import ClientError
from langgraph.graph import END, START, StateGraph
from langgraph.runtime import Runtime
from langsmith import tracing_context  # installed with langgraph

from brief_numbers import numbers_in
from brief_writer import (
    PROMPT_VERSION,
    BriefWriter,
    Draft,
    DraftSentence,
    parse_draft,
    record_names,
    retry_messages,
    user_message,
    writer_failed,
)
from config import Settings
from rag_index import HandbookIndex, PatientRecordsIndex
from records_client import RecordsClient
from schemas import Brief, HandbookSource, RecordSentence, RecordSource, Suggestion
from summarizer import InvalidOutput

# A brief has no question to search with, so these stand in for one, over the size budget only.
RECORD_QUERIES = (
    "מה עלה בפגישות האחרונות",
    "מצב רוח, תסמינים וקשיים",
    "שינה, תפקוד ושגרה יומית",
    "משימות בית והתקדמות בהן",
    "מטרות הטיפול ונושאים להמשך",
)
HANDBOOK_QUERIES = ("הכנה לפגישה", "תיעוד הפגישה")

MAX_WRITES = 2
MAX_RECORD_SENTENCES = 12
MAX_SUGGESTIONS = 3
MAX_TEXT = 500
MAX_SOURCES = 10
# Variables of LangChain's removed tracer: with one set, a run raises unless tracing is on.
OLD_TRACING_VARS = ("LANGCHAIN_TRACING", "LANGCHAIN_HANDLER")


@dataclass
class BriefReport:
    """What a run did, for its trace. It is filled as the run goes, so a failed run has it too."""

    # Note ids of the notes given whole, oldest first.
    whole_notes: list[str] = field(default_factory=list)
    # (chunk id, score): chunks found by search, over the size budget only.
    retrieved_records: list[tuple[str, float]] = field(default_factory=list)
    retrieved_handbook: list[tuple[str, float]] = field(default_factory=list)
    attempts: int = 0
    # How many problems the source check found in each draft. 0 means it passed.
    check_problems: list[int] = field(default_factory=list)
    input_tokens: int = 0
    output_tokens: int = 0
    # Model calls repeated because the model skipped the tool (model_request.with_tool_retry).
    tool_retries: int = 0
    # The chunks as the model got them: content, traced only when switched on.
    prompt: str | None = field(default=None, repr=False)


@dataclass(frozen=True)
class _Caller:
    # Runtime context, not state: the token is never part of what the graph passes around.
    token: str = field(repr=False)
    patient_id: str
    report: BriefReport


class _State(TypedDict, total=False):
    focus_topics: list[str]
    # By the id the model sees: r1, r2, … and h1, h2, …
    records: dict[str, RecordSource]
    required: list[list[str]]  # the ids of each note the brief must cite, oldest first
    handbook: dict[str, HandbookSource]
    record_chunks: list[dict]
    messages: list[dict]
    draft: Draft
    answer: dict
    record_sentences: list[RecordSentence]
    suggestions: list[Suggestion]
    errors: list[str]
    # A first draft that is valid but misses required notes: (notes cited, sentences, suggestions).
    fallback: tuple[int, list[RecordSentence], list[Suggestion]]
    retry_failed: bool  # the model failed on the retry, and the fallback is what gets saved
    brief: Brief


def _source_check(
    name: str,
    drafted: list[DraftSentence],
    retrieved: dict,
    shape: type,
    limit: int,
    texts: dict[str, str] | None = None,
) -> tuple[list, list[str]]:
    """The sentences that pass, at most `limit`, and what is wrong with the others.

    With `texts` (what each source id holds), every number in a sentence must be in a source it
    cites, in the same written form.
    """
    kept, errors = [], []
    for number, item in enumerate(drafted, 1):
        ids = list(dict.fromkeys(item.source_ids))
        unknown = [source_id for source_id in ids if source_id not in retrieved]
        if not item.text.strip() or len(item.text) > MAX_TEXT:
            problem = f"הטקסט ריק או ארוך מ-{MAX_TEXT} תווים"
        elif not ids:
            problem = "אין source_ids"
        elif unknown:
            problem = f"source_ids שאינם מהקטעים המתאימים: {', '.join(unknown)}"
        elif len(ids) > MAX_SOURCES:
            problem = f"יותר מ-{MAX_SOURCES} source_ids"
        elif texts is not None and (missing := _missing_numbers(item.text, ids, texts)):
            problem = f"מספרים שלא כתובים כך במקורות שצוינו: {', '.join(missing)}"
        else:
            sources = []
            for source_id in ids:
                if retrieved[source_id] not in sources:  # two chunks of one note
                    sources.append(retrieved[source_id])
            kept.append(shape(text=item.text, sources=sources))
            continue
        errors.append(f"{name}, משפט {number}: {problem}")
    if len(kept) > limit:
        errors.append(f"{name}: יותר מ-{limit} משפטים")
    return kept[:limit], errors


def _missing_numbers(text: str, ids: list[str], texts: dict[str, str]) -> list[str]:
    """The numbers of `text` that none of these sources has."""
    known = set(numbers_in(" ".join(texts[source_id] for source_id in ids)))
    return [number for number in numbers_in(text) if number not in known]


class BriefGraph:
    def __init__(
        self,
        settings: Settings,
        records: RecordsClient,
        records_index: PatientRecordsIndex,
        handbook_index: HandbookIndex,
        writer: BriefWriter,
    ):
        self._time_zone = ZoneInfo(settings.app_time_zone)
        self._records_max_chars = settings.brief_records_max_chars
        self._newest_notes = settings.brief_newest_notes
        self._records = records
        self._records_index = records_index
        self._handbook_index = handbook_index
        self._writer = writer
        self._graph = self._build()

    def run(self, token: str, patient_id: str, report: BriefReport | None = None) -> Brief:
        """Writes the patient's brief, saves it and returns it. A failure saves nothing."""
        for name in OLD_TRACING_VARS:
            os.environ.pop(name, None)
        # This wins over the environment and over langsmith.configure().
        with tracing_context(enabled=False):
            caller = _Caller(token, patient_id, report or BriefReport())
            return self._graph.invoke({}, context=caller)["brief"]

    def _build(self):
        graph = StateGraph(_State, context_schema=_Caller)
        for node in (
            self._sync,
            self._read_records,
            self._search_handbook,
            self._write,
            self._check,
            self._save,
        ):
            graph.add_node(node.__name__.lstrip("_"), node)
        graph.add_edge(START, "sync")
        graph.add_edge("sync", "read_records")
        graph.add_conditional_edges(
            "read_records",
            lambda state: "search_handbook" if state["records"] else "save",
            ["search_handbook", "save"],
        )
        graph.add_edge("search_handbook", "write")
        graph.add_conditional_edges(
            "write",
            lambda state: "save" if state.get("retry_failed") else "check",
            ["check", "save"],
        )
        graph.add_conditional_edges("check", self._after_check, ["write", "save"])
        graph.add_edge("save", END)
        return graph.compile()

    def _after_check(self, state: _State, runtime: Runtime[_Caller]) -> str:
        retry = state["errors"] and runtime.context.report.attempts < MAX_WRITES
        return "write" if retry else "save"

    def _sync(self, state: _State, runtime: Runtime[_Caller]) -> _State:
        caller = runtime.context
        patient = self._records.get_patient(caller.token, caller.patient_id)
        notes = self._records.list_notes(caller.token, caller.patient_id)
        self._records_index.sync(caller.patient_id, notes)
        return {"focus_topics": [topic for topic in patient.focus_topics if topic.strip()]}

    def _read_records(self, state: _State, runtime: Runtime[_Caller]) -> _State:
        patient_id, report = runtime.context.patient_id, runtime.context.report
        notes = self._records_index.notes(patient_id)  # oldest first
        if sum(len(note.text) for note in notes) <= self._records_max_chars:
            whole, hits = notes, []
        else:
            whole, room = [], self._records_max_chars
            for position, note in enumerate(reversed(notes[-self._newest_notes :])):
                if position == 0 or len(note.text) <= room:  # the newest note always goes
                    whole.insert(0, note)
                    room -= len(note.text)
            skip = {note.note_id for note in whole}
            queries = [*RECORD_QUERIES, *state["focus_topics"]]
            hits = []
            for hit in self._records_index.search(patient_id, queries, skip):
                if len(hit.chunk.text) <= room:
                    hits.append(hit)
                    room -= len(hit.chunk.text)
        report.whole_notes = [note.note_id for note in whole]
        report.retrieved_records = [(hit.chunk.chunk_id, hit.score) for hit in hits]
        # (created_at, note_id, chunk number, text): whole notes and chunks, oldest first.
        items = [(note.created_at, note.note_id, 0, note.text) for note in whole]
        for hit in hits:
            number = int(hit.chunk.chunk_id.rsplit("#", 1)[1])
            items.append((hit.chunk.created_at, hit.chunk.note_id, number, hit.chunk.text))
        items.sort(key=lambda item: (datetime.fromisoformat(item[0]), item[1], item[2]))
        sources, chunks, ids_by_note = {}, [], {}
        for number, (created_at, note_id, _, text) in enumerate(items, 1):
            source_id = f"r{number}"
            day = self._day(created_at)
            sources[source_id] = RecordSource(note_id=note_id, note_date=day)
            chunks.append({"id": source_id, "note_date": day, "text": text})
            ids_by_note.setdefault(note_id, []).append(source_id)  # oldest note first
        required = list(ids_by_note.values())[-self._newest_notes :]
        return {"records": sources, "required": required, "record_chunks": chunks}

    def _search_handbook(self, state: _State, runtime: Runtime[_Caller]) -> _State:
        hits = self._handbook_index.search([*HANDBOOK_QUERIES, *state["focus_topics"]])
        report = runtime.context.report
        report.retrieved_handbook = [(h.chunk.chunk_id, h.score) for h in hits]
        sources, chunks = {}, []
        for number, hit in enumerate(hits, 1):
            source_id, chunk = f"h{number}", hit.chunk
            sources[source_id] = HandbookSource(
                doc_id=chunk.doc_id,
                title=chunk.title,
                section=chunk.section,
                version=chunk.version,
            )
            chunks.append(
                {"id": source_id, "title": chunk.title, "section": chunk.section, "text": chunk.text}
            )
        message = user_message(state["record_chunks"], chunks, state["required"])
        report.prompt = message["content"][0]["text"]
        return {"handbook": sources, "messages": [message]}

    def _write(self, state: _State, runtime: Runtime[_Caller]) -> _State:
        messages = state["messages"]
        if state.get("errors"):
            messages = [*messages, *retry_messages(state["answer"], state["errors"])]
        report = runtime.context.report
        report.attempts += 1
        response = None
        try:
            response = self._writer.converse(messages)
            usage = response.get("usage") or {}
            report.input_tokens += usage.get("inputTokens", 0)
            report.output_tokens += usage.get("outputTokens", 0)
            report.tool_retries += response.get("tool_retries", 0)
            draft, answer = parse_draft(response)
        except (ClientError, InvalidOutput) as error:
            # Only a retry has a fallback.
            if "fallback" not in state or not writer_failed(error, response):
                raise
            _, sentences, suggestions = state["fallback"]
            return {"record_sentences": sentences, "suggestions": suggestions, "retry_failed": True}
        return {"draft": draft, "answer": answer}

    def _check(self, state: _State, runtime: Runtime[_Caller]) -> _State:
        draft = state["draft"]
        sentences, errors = _source_check(
            "record_sentences",
            draft.record_sentences,
            state["records"],
            RecordSentence,
            MAX_RECORD_SENTENCES,
            {item["id"]: f"{item['text']} {item['note_date']}" for item in state["record_chunks"]},
        )
        suggestions, suggestion_errors = _source_check(
            "suggestions", draft.suggestions, state["handbook"], Suggestion, MAX_SUGGESTIONS
        )
        errors += suggestion_errors
        cited = [source for sentence in sentences for source in sentence.sources]
        missing = [ids for ids in state["required"] if state["records"][ids[0]] not in cited]
        covered = len(state["required"]) - len(missing)
        valid = not errors
        if missing:
            errors.append(f"record_sentences: אין משפט שמבוסס על הרשומות: {record_names(missing)}")
        report = runtime.context.report
        report.check_problems.append(len(errors))
        result = {"record_sentences": sentences, "suggestions": suggestions, "errors": errors}
        if report.attempts == 1 and valid and missing:
            result["fallback"] = (covered, sentences, suggestions)
        elif "fallback" in state and state["fallback"][0] > covered:
            _, result["record_sentences"], result["suggestions"] = state["fallback"]
        return result

    def _save(self, state: _State, runtime: Runtime[_Caller]) -> _State:
        sentences = state.get("record_sentences", [])
        brief = Brief(
            status="ok" if sentences else "not_enough_information",
            generated_at=datetime.now(UTC).strftime("%Y-%m-%dT%H:%M:%SZ"),
            prompt_version=PROMPT_VERSION,
            record_sentences=sentences,
            suggestions=state.get("suggestions", []) if sentences else [],
        )
        caller = runtime.context
        self._records.save_brief(caller.token, caller.patient_id, brief.model_dump())
        return {"brief": brief}

    def _day(self, created_at: str) -> str:
        return datetime.fromisoformat(created_at).astimezone(self._time_zone).date().isoformat()
