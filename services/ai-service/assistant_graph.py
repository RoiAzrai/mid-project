"""The therapist assistant as a small graph. The only log line is a reason code for a malformed tool call.

model → tools → model … → check (→ model once more)

Code, not the model, enforces the limits: the tool list, the round cap, one patient brief per
message, the number check and the patient's name on a brief reply. Tool results go to the model
only as tool results, and without internal ids. The therapist's token is never part of what the
model sees.

LangSmith tracing is forced off: its runs would carry names, messages and tool results.
"""

import json
import logging
import os
import re
from dataclasses import asdict, dataclass, field
from typing import TypedDict

from langgraph.graph import END, START, StateGraph
from langgraph.runtime import Runtime
from langsmith import tracing_context  # installed with langgraph
from pydantic import BaseModel, ConfigDict, Field, ValidationError

from assistant_actions import (
    ACTION_SAVE_SUMMARY,
    ActionsError,
    ActionStore,
    valid_save_summary,
)
from assistant_model import AssistantModel
from assistant_tools import NOT_FOUND, AssistantTools, Candidates, PatientBrief, Refusal, WeekAppointments
from brief_graph import OLD_TRACING_VARS, BriefReport
from config import Settings
from embedder import EmbeddingError
from handbook_loader import HandbookError
from schemas import AssistantReply, ChatMessage, HandbookSource, MissingSummaryItem, NamedPatient, ProposalCard
from summarizer import InvalidOutput

logger = logging.getLogger(__name__)

ROUND_CAP_MESSAGE = "לא הצלחתי להשלים את הבקשה בכמות הצעדים המותרת. נסו לשאול שאלה ממוקדת יותר."
NUMBERS_MESSAGE = (
    "לא הצלחתי לנסח תשובה שכל המספרים בה מבוססים על הנתונים. אפשר לבדוק במסכי האפליקציה."
)
REWRITE_PROMPT = (
    "בתשובה יש מספרים שלא מופיעים בתוצאות הכלים בהודעה הזו: {numbers}. "
    "הפעל כלי כדי לקבל את הנתונים, או אמור במפורש שאין לך את המידע הזה. "
    "אל תשאיר משפט שהמספר הוסר ממנו (למשל \"פחות מ- שעות\" או \"נרשם ב-\")."
)
# What the model is told about a call it got wrong. Built from fixed text and the allowed argument keys of
# the tool: it never quotes the call, its arguments or an unknown tool's name.
UNKNOWN_TOOL_MESSAGE = "כלי לא מוכר; השתמש רק בכלים שברשימת הכלים"
HANDBOOK_UNAVAILABLE = "לא הצלחתי לבדוק את נוהלי המרפאה עכשיו. נסו שוב בעוד רגע."
FAILED_REPLIES = (ROUND_CAP_MESSAGE, NUMBERS_MESSAGE, HANDBOOK_UNAVAILABLE)
# A message with this word is a handbook question: "נוהלי" contains it too.
HANDBOOK_WORD = "נוהל"
# The id of the search the graph runs itself, before the model: it is shown to the model as a tool call.
FIRST_SEARCH_ID = "handbook-first"
# What the model is told when a proposal is not made. Fixed text, without digits: a number in a
# tool result counts as known for the number check.
PROPOSAL_AFTER_TAINT = (
    "הצעה לשמירה לא מותרת אחרי קריאה לכלי שמחזיר טקסט חופשי שנכתב על ידי אחרים בהודעה הזו. "
    "אמור למטפל/ת שאפשר לבקש שוב בהודעה חדשה."
)
PROPOSAL_UNAVAILABLE = "הצעת שמירה לא זמינה כרגע. אפשר לשמור את הסיכום במסכי האפליקציה."
PROPOSAL_INVALID = "הטקסט של הסיכום או של המשימות לבית ריק או ארוך מדי. קצר או תקן והצע שוב."
PROPOSAL_NUMBERS = (
    "הסיכום כולל מספרים שלא מופיעים בתוצאות הכלים בהודעה הזו: {numbers}. הצעה לא נוצרה ושום דבר לא "
    "נשמר. נסח את הסיכום מחדש בלי מספרים שאינם בתוצאות הכלים, והצע שוב."
)
ONE_PROPOSAL_ONLY = "הצעה אחת בכל הודעה. ההצעה הראשונה כבר מוצגת למטפל/ת."
PROPOSAL_CARD_TITLE = "הצעה לשמירה: סיכום כללי עבור {name}"
HOMEWORK_TITLE = "משימות לבית:"
ONE_BRIEF_ONLY = (
    "get_patient_brief פועל פעם אחת בכל הודעה. ענה לפי התוצאה שכבר התקבלה. "
    "אם התבקש תקציר למטופל/ת נוסף/ת, אמור למטפל/ת שאפשר להציג תקציר של מטופל/ת אחד/ת בלבד "
    "בכל הודעה, ושאת המטופל/ת הנוסף/ת יש לבקש בהודעה חדשה."
)

# "1." or "2)" opening a line, with text after it. A time, date or decimal has no space there.
LIST_MARKER = re.compile(r"^[ \t]*\d{1,2}[.)](?=[ \t]+\S)", re.MULTILINE)
# Amazon Nova writes its reasoning into the answer.
THINKING = re.compile(r"<thinking>.*?</thinking>", re.DOTALL)


# The therapist's own word in the last message that lets the "write a summary" buttons show.
SUMMARY_WORD = "סיכום"


class _NoArguments(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)


class _Patient(_NoArguments):
    patient: str


class _Query(_NoArguments):
    query: str


class _SaveSummary(_NoArguments):
    patient: str
    text: str
    homework: str  # "" when there is none


class _Range(_NoArguments):
    # "from" is a Python keyword, so the field has an alias. Both are "" for the working week.
    from_: str = Field(alias="from")
    to: str


# Tools whose result is free text written by others.
TAINTING_TOOLS = (
    "patient_notes_for_summary",
    "get_patient_brief",
    "search_handbook",
    "list_patient_sources",
)
# A propose_* tool only stores a proposal; the therapist's button is what saves. After a tool that
# returned free text written by others (TAINTING_TOOLS), every propose_* tool is refused in code,
# except these. Why they are allowed: writing a summary needs the notes and transcripts, which are
# such text, so the exception cannot be avoided; and the card shows the FULL text that will be
# saved, the patient is chosen by the therapist's words and checked by code against the therapist's
# own patient list, and the save is a write into the therapist's own record that the therapist
# reads before pressing the button. Any other propose_* tool added later stays blocked after tainting.
TAINT_ALLOWED_PROPOSALS = frozenset({"propose_save_summary", "propose_save_brief"})
PROPOSE_PREFIX = "propose_"
# The read tools that take a patient's name and need no more than the tool's own call.
READ_TOOLS = ("patient_overview", "list_patient_sources", "patient_notes_for_summary")

def invalid_call_message(tool: str | None) -> str:
    """The fixed text for a call that is not run: the tool's own argument keys, or "unknown tool"."""
    model = ARGUMENTS.get(tool or "")
    if model is None:
        return UNKNOWN_TOOL_MESSAGE
    keys = [field.alias or name for name, field in model.model_fields.items()]
    if not keys:
        return f"קריאה לא תקינה לכלי {tool}; הכלי לא מקבל ארגומנטים, קרא לו בלי שדות"
    return f"קריאה לא תקינה לכלי {tool}; השדות המותרים: {', '.join(keys)}"


ARGUMENTS = {
    "list_patients": _NoArguments,
    "patient_overview": _Patient,
    "list_patient_sources": _Patient,
    "patient_notes_for_summary": _Patient,
    "list_clinic_files": _NoArguments,
    "todays_appointments": _NoArguments,
    "next_appointment": _NoArguments,
    "get_patient_brief": _Patient,
    "search_handbook": _Query,
    "week_appointments": _Range,
    "propose_save_summary": _SaveSummary,
}


@dataclass(frozen=True)
class _ToolCall:
    tool_use_id: str
    name: str = field(repr=False)
    arguments: BaseModel | None = field(repr=False)
    # "unknown_tool" or "bad_tool_args" for a call that is not run; its name and arguments are never used.
    invalid: str | None = None


@dataclass
class AssistantContent:
    """Message text, tool arguments and results: kept only with LANGFUSE_LOG_CONTENT on (synthetic data)."""

    messages: list[dict] = field(default_factory=list, repr=False)  # the request: role and content
    tool_calls: list[dict] = field(default_factory=list, repr=False)  # name, arguments, result: in order
    handbook_chunks: list[str] = field(default_factory=list, repr=False)  # the text of every chunk given to the model
    reply: str | None = field(default=None, repr=False)  # the final reply, as the caller gets it


@dataclass
class AssistantReport:
    """What a run did, for its trace. It is filled as the run goes, so a failed run has it too.

    Tool names, chunk ids and numbers only. `content` is the one exception, and it is None unless
    LANGFUSE_LOG_CONTENT is on.
    """

    tools: list[str] = field(default_factory=list)  # the tools run, in order
    # (chunk id, score) of every search_handbook call
    retrieved_handbook: list[tuple[str, float]] = field(default_factory=list)
    # The assistant model's own tokens. The brief writer's are in `brief`.
    input_tokens: int = 0
    output_tokens: int = 0
    brief: BriefReport | None = None  # set when get_patient_brief ran
    # A reason code for each malformed tool call the model was told to retry. No names, no arguments.
    invalid_calls: list[str] = field(default_factory=list)
    empty_retries: int = 0  # model calls repeated after an empty answer
    content: AssistantContent | None = field(default=None, repr=False)


@dataclass
class _Request:
    """One message's context. It is dropped with the reply: nothing is kept between messages."""

    token: str = field(repr=False)
    report: AssistantReport
    today: str = ""  # the date text the model got
    patient: PatientBrief | None = None
    handbook_sources: list[HandbookSource] = field(default_factory=list)
    # The digits in every tool result of this message.
    numbers: set[str] = field(default_factory=set)
    # True once a tool returned free text written by others: a propose_* tool then needs TAINT_ALLOWED_PROPOSALS.
    tainted: bool = False
    # From the verified token and the request: never from the model.
    therapist_id: str = ""
    session_id: str | None = None
    proposal: ProposalCard | None = None
    # From the week tool's result of this message: past meetings without a summary. Never from the model.
    missing_summaries: list[MissingSummaryItem] = field(default_factory=list)


class _State(TypedDict, total=False):
    messages: list[dict]
    calls: list[_ToolCall]
    text: str
    rounds: int
    rewritten: bool
    empty_retried: bool
    reply: str


def _numbers(text: str) -> dict[str, str]:
    """Each run of digits by its value, so "09" and "9" are the same number."""
    runs = re.findall(r"\d+", text)
    return {"".join(str(int(digit)) for digit in run).lstrip("0") or "0": run for run in runs}


def _unknown(body: str, numbers: set[str]) -> list[str]:
    """The numbers written in `body` that no tool result of this message gave, as written."""
    return [written for value, written in _numbers(body).items() if value not in numbers]


def _without_versions(text: str, versions: frozenset[str]) -> str:
    """Takes out a handbook version written after "גרסה", such as "גרסה 1.0". Only that: "48" stays."""
    for version in sorted(versions, key=len, reverse=True):
        text = re.sub(rf"גרסה[\s:]*{re.escape(version)}(?!\d)", " ", text)
    return text


def _values(result) -> str:
    """The values of a tool result, without its keys."""
    if isinstance(result, dict):
        result = list(result.values())
    if isinstance(result, list):
        return " ".join(_values(item) for item in result)
    return "" if result is None else str(result)


def _week_result(week: WeekAppointments) -> dict:
    """The model's view of the week: the range is keyed "from" and "to", as the tool takes it."""
    result = asdict(week)
    result.pop("missing_summaries")  # for the buttons only
    result["from"] = result.pop("range_from")
    result["to"] = result.pop("range_to")
    return result


def _card_text(name: str, text: str, homework: str | None) -> str:
    """The card the therapist reads before pressing the button: a fixed title, the patient and the
    whole text. Built from the validated parameters, never from the model's reply."""
    lines = [PROPOSAL_CARD_TITLE.format(name=name), "", text]
    if homework:
        lines += ["", HOMEWORK_TITLE, homework]
    return "\n".join(lines)


def _failed(content: str) -> bool:
    """A fixed failure message, with or without a patient's name in front; or a bare "לא נמצא"."""
    text = content.strip()
    return text.endswith(FAILED_REPLIES) or text.rstrip(".") == NOT_FOUND


def _without_failed_turns(messages: list[ChatMessage]) -> list[ChatMessage]:
    """A failed answer is left out with the question it answered, so the next answer does not copy
    the failure. The current question, the last user message, is never left out."""
    current = max((index for index, m in enumerate(messages) if m.role == "user"), default=-1)
    kept: list[tuple[int, ChatMessage]] = []
    for index, message in enumerate(messages):
        if message.role == "assistant" and _failed(message.content):
            if kept and kept[-1][1].role == "user" and kept[-1][0] != current:
                kept.pop()
            continue
        kept.append((index, message))
    return [message for _, message in kept]


def _history(messages: list[ChatMessage]) -> list[dict]:
    """Converse takes turns that start with the user and alternate."""
    turns: list[dict] = []
    for message in _without_failed_turns(messages):
        if not turns and message.role != "user":
            continue
        if turns and turns[-1]["role"] == message.role:
            turns[-1]["content"].append({"text": message.content})
        else:
            turns.append({"role": message.role, "content": [{"text": message.content}]})
    return turns


def _stop_reason_code(value) -> str:
    """The stop reason as a log code. Anything but a plain lowercase word is "other"."""
    text = value if isinstance(value, str) else ""
    return f"stop_reason:{text}" if re.fullmatch(r"[a-z_]{1,30}", text) else "stop_reason:other"


def _parse(response: dict) -> tuple[dict, str, list[_ToolCall]]:
    """The model's message, its text and its tool calls. Output of another shape raises
    InvalidOutput with a reason code that holds none of the model's text. A call to an unknown tool
    or with bad arguments is not an error here: it is kept, marked invalid, and answered with an
    error result so the model can try again."""
    reason = "bad_shape"
    try:
        stop_reason = response["stopReason"]
        message = response["output"]["message"]
        if stop_reason == "tool_use":
            reason = "no_tool_calls"
            calls = []
            for block in message["content"]:
                if "toolUse" not in block:
                    continue
                use = block["toolUse"]
                reason = "bad_shape"
                tool_use_id, name = use["toolUseId"], use["name"]
                if not isinstance(tool_use_id, str) or not isinstance(name, str):
                    raise TypeError
                model = ARGUMENTS.get(name)
                if model is None:
                    calls.append(_ToolCall(tool_use_id, name, None, "unknown_tool"))
                    continue
                try:
                    arguments = model.model_validate(use.get("input"))
                except ValidationError:
                    # The error can quote the model's text: it is dropped here.
                    calls.append(_ToolCall(tool_use_id, name, None, "bad_tool_args"))
                    continue
                calls.append(_ToolCall(tool_use_id, name, arguments))
                reason = "no_tool_calls"
            if calls:
                return message, "", calls
            reason = "no_tool_calls"
        elif stop_reason == "end_turn":
            text = "".join(block.get("text", "") for block in message["content"])
            text = THINKING.sub("", text).strip()
            if text:
                return message, text, []
            reason = "empty_text"
        else:
            reason = _stop_reason_code(stop_reason)
    except (KeyError, TypeError, AttributeError, ValidationError):
        # The error can quote the model's text, so it goes no further than this. `reason` is the step it failed in.
        pass
    raise InvalidOutput(reason)


class AssistantGraph:
    def __init__(
        self,
        settings: Settings,
        tools: AssistantTools,
        model: AssistantModel,
        actions: ActionStore | None = None,
    ):
        self._actions = actions
        self._max_rounds = settings.assistant_max_tool_rounds
        self._log_content = settings.langfuse_log_content
        self._tools = tools
        self._model = model
        self._graph = self._build()

    def run(
        self,
        token: str,
        messages: list[ChatMessage],
        report: AssistantReport | None = None,
        therapist_id: str = "",
        session_id: str | None = None,
    ) -> AssistantReply:
        """The reply to the last message. A service or model failure raises.

        `therapist_id` is the verified token's, `session_id` the browser's conversation id."""
        for name in OLD_TRACING_VARS:
            os.environ.pop(name, None)
        today = self._model.today()
        # The digits of the date text count as known, like those of a tool result.
        request = _Request(
            token,
            report or AssistantReport(),
            today,
            numbers=set(_numbers(today)),
            therapist_id=therapist_id,
            session_id=session_id,
        )
        if self._log_content:
            request.report.content = AssistantContent(messages=[m.model_dump() for m in messages])
        # Two steps a round, and room for the rewrite. This wins over the environment.
        config = {"recursion_limit": 2 * self._max_rounds + 20}
        with tracing_context(enabled=False):
            try:
                first_search = self._handbook_first(request, messages)
            except (EmbeddingError, HandbookError):
                # A fixed text, and the model is not asked to answer from the history alone.
                if request.report.content is not None:
                    request.report.content.reply = HANDBOOK_UNAVAILABLE
                return AssistantReply(
                    reply=HANDBOOK_UNAVAILABLE,
                    patient_id=None,
                    brief=None,
                    handbook_sources=[],
                    patients=self._patients(token, HANDBOOK_UNAVAILABLE, messages),
                )
            state = self._graph.invoke(
                {"messages": [*_history(messages), *first_search], "rounds": 0},
                config,
                context=request,
            )
        # Tool results are JSON, so a quote in a handbook text arrives as \" and a model can copy it.
        reply, patient = state["reply"].replace('\\"', '"'), request.patient
        if patient and " ".join(patient.patient_name.split()) not in " ".join(reply.split()):
            reply = f"לגבי {patient.patient_name}: {reply}"
        if request.report.content is not None:
            request.report.content.reply = reply
        return AssistantReply(
            reply=reply,
            patient_id=patient.patient_id if patient else None,
            brief=patient.brief if patient else None,
            handbook_sources=request.handbook_sources,
            patients=self._patients(token, reply, messages),
            proposal=request.proposal,
            # Only when the therapist asked about a summary: a week list alone shows no buttons.
            missing_summaries=request.missing_summaries if SUMMARY_WORD in messages[-1].content else [],
        )

    def _patients(self, token: str, reply: str, messages: list[ChatMessage]) -> list[NamedPatient]:
        """Who the reply is about: those named in it, then those named only in the question."""
        return [
            NamedPatient(patient_id=p.patient_id, display_name=p.display_name)
            for p in self._tools.patients_named(token, reply, messages[-1].content)
        ]

    def _build(self):
        graph = StateGraph(_State, context_schema=_Request)
        graph.add_node("model", self._call_model)
        graph.add_node("tools", self._run_tools)
        graph.add_node("check", self._check)
        graph.add_edge(START, "model")
        graph.add_conditional_edges("model", self._after_model, ["tools", "check", END])
        graph.add_edge("tools", "model")
        graph.add_conditional_edges(
            "check", lambda state: END if "reply" in state else "model", ["model", END]
        )
        return graph.compile()

    def _call_model(self, state: _State, runtime: Runtime[_Request]) -> _State:
        report = runtime.context.report
        retried = state.get("empty_retried", False)
        while True:
            response = self._model.converse(state["messages"], runtime.context.today)
            usage = response.get("usage") or {}
            report.input_tokens += usage.get("inputTokens", 0)
            report.output_tokens += usage.get("outputTokens", 0)
            try:
                message, text, calls = _parse(response)
                break
            except InvalidOutput as exc:
                # An empty answer is asked for once more in a run; a second one is a failure.
                if exc.reason != "empty_text" or retried:
                    raise
                retried = True
                report.empty_retries += 1
        update: _State = {
            "messages": [*state["messages"], message],
            "text": text,
            "calls": calls,
            "empty_retried": retried,
        }
        if calls and state["rounds"] >= self._max_rounds:
            update["reply"] = ROUND_CAP_MESSAGE
        return update

    def _handbook_first(self, request: _Request, messages: list[ChatMessage]) -> list[dict]:
        """A question about the handbook is searched in code before the model. The search is put in
        the transcript as the model's own tool call and result, so its chunks, sources and numbers
        belong to this message, whatever the old answers say. Other messages: nothing."""
        if not messages or messages[-1].role != "user" or HANDBOOK_WORD not in messages[-1].content:
            return []
        query = messages[-1].content
        request.report.tools.append("search_handbook")
        result = self._search_handbook(request, query)
        request.tainted = True
        self._record(request, "search_handbook", {"query": query}, result)
        request.numbers |= _numbers(_values(result)).keys()
        return [
            {
                "role": "assistant",
                "content": [
                    {"toolUse": {"toolUseId": FIRST_SEARCH_ID, "name": "search_handbook", "input": {"query": query}}}
                ],
            },
            {
                "role": "user",
                "content": [
                    {
                        "toolResult": {
                            "toolUseId": FIRST_SEARCH_ID,
                            "content": [{"text": json.dumps(result, ensure_ascii=False)}],
                        }
                    }
                ],
            },
        ]

    def _after_model(self, state: _State) -> str:
        if "reply" in state:
            return END
        return "tools" if state["calls"] else "check"

    def _run_tools(self, state: _State, runtime: Runtime[_Request]) -> _State:
        request = runtime.context
        results = []
        for call in state["calls"]:
            if call.invalid is not None:
                # Not run and not recorded by name: only that a call was malformed, and why.
                request.report.invalid_calls.append(call.invalid)
                logger.warning("Assistant tool call invalid: reason=%s", call.invalid)
                results.append(
                    {
                        "toolResult": {
                            "toolUseId": call.tool_use_id,
                            "status": "error",
                            "content": [{"text": invalid_call_message(None if call.invalid == "unknown_tool" else call.name)}],
                        }
                    }
                )
                continue
            result = self._run_tool(request, call)
            self._record(request, call.name, call.arguments.model_dump(by_alias=True), result)
            request.numbers |= _numbers(_values(result)).keys()
            text = json.dumps(result, ensure_ascii=False)
            results.append(
                {"toolResult": {"toolUseId": call.tool_use_id, "content": [{"text": text}]}}
            )
        return {
            "messages": [*state["messages"], {"role": "user", "content": results}],
            "rounds": state["rounds"] + 1,
        }

    @staticmethod
    def _record(request: _Request, name: str, arguments: dict, result: dict) -> None:
        """For the trace, with content on only."""
        content = request.report.content
        if content is not None:
            content.tool_calls.append({"name": name, "arguments": arguments, "result": result})

    def _run_tool(self, request: _Request, call: _ToolCall) -> dict:
        """What the model is told. No internal id is in it."""
        report = request.report
        report.tools.append(call.name)  # one of ARGUMENTS, never other model text
        if call.name in TAINTING_TOOLS:
            request.tainted = True
        if call.name.startswith(PROPOSE_PREFIX) and request.tainted and call.name not in TAINT_ALLOWED_PROPOSALS:
            return {"refused": PROPOSAL_AFTER_TAINT}
        if call.name == "propose_save_summary":
            return self._propose_save_summary(request, call.arguments)
        if call.name == "todays_appointments":
            return asdict(self._tools.todays_appointments(request.token))
        if call.name == "next_appointment":
            return asdict(self._tools.next_appointment(request.token))
        if call.name == "search_handbook":
            return self._search_handbook(request, call.arguments.query)
        if call.name == "list_patients":
            return asdict(self._tools.list_patients(request.token))
        if call.name == "list_clinic_files":
            return asdict(self._tools.list_clinic_files(request.token))
        if call.name in READ_TOOLS:
            outcome = getattr(self._tools, call.name)(request.token, call.arguments.patient)
            if isinstance(outcome, Refusal):
                return {"refusal": outcome.message}
            if isinstance(outcome, Candidates):
                return {"several_matches": [p.display_name for p in outcome.patients]}
            return asdict(outcome)
        if call.name == "week_appointments":
            outcome = self._tools.week_appointments(
                request.token, call.arguments.from_, call.arguments.to
            )
            if isinstance(outcome, Refusal):
                return {"refusal": outcome.message}
            request.missing_summaries = [
                MissingSummaryItem(patient_name=m.patient_name, when=m.when) for m in outcome.missing_summaries
            ]
            return _week_result(outcome)
        # Once, whatever the outcome: the model can neither pick one of several matches nor try
        # other names, and a reply has room for one brief.
        if report.brief is not None:
            return {"not_run": ONE_BRIEF_ONLY}
        report.brief = BriefReport()
        outcome = self._tools.get_patient_brief(
            request.token, call.arguments.patient, report.brief
        )
        if isinstance(outcome, Refusal):
            return {"refusal": outcome.message}
        if isinstance(outcome, Candidates):
            return {"several_matches": [p.display_name for p in outcome.patients]}
        request.patient = outcome
        brief = outcome.brief
        return {
            "patient_name": outcome.patient_name,
            "status": brief.status,
            "record_sentences": [
                {"text": s.text, "note_dates": [source.note_date for source in s.sources]}
                for s in brief.record_sentences
            ],
            "suggestions": [
                {
                    "text": s.text,
                    "sources": [source.model_dump(exclude={"doc_id"}) for source in s.sources],
                }
                for s in brief.suggestions
            ],
        }

    def _propose_save_summary(self, request: _Request, arguments: _SaveSummary) -> dict:
        """Stores a pending proposal, and only that. The model is told {"proposed": true}: the card,
        with the full text, is built here and goes to the therapist in AssistantReply.proposal."""
        if self._actions is None or not self._actions.configured or not request.session_id or not request.therapist_id:
            return {"not_proposed": PROPOSAL_UNAVAILABLE}
        if request.proposal is not None:
            return {"not_run": ONE_PROPOSAL_ONLY}
        found = self._tools.find_patient(request.token, arguments.patient)
        if isinstance(found, Refusal):
            return {"refusal": found.message}
        if isinstance(found, Candidates):
            return {"several_matches": [p.display_name for p in found.patients]}
        text, homework = arguments.text.strip(), arguments.homework.strip()
        params = valid_save_summary(
            {"patient_id": found.patient_id, "text": text, "homework": homework or None}
        )
        if params is None:
            return {"not_proposed": PROPOSAL_INVALID}
        # The same check as a reply: clinical text with a number no tool gave is not stored.
        unknown = self._unknown_numbers(f"{text}\n{homework}", request.numbers)
        if unknown:
            return {"not_proposed": PROPOSAL_NUMBERS.format(numbers=", ".join(unknown))}
        try:
            stored = self._actions.propose(
                request.therapist_id, request.session_id, ACTION_SAVE_SUMMARY, params.model_dump()
            )
        except ActionsError:
            return {"not_proposed": PROPOSAL_UNAVAILABLE}
        request.proposal = ProposalCard(
            proposal_id=stored.proposal_id,
            card_text=_card_text(found.display_name, params.text, params.homework),
            action=ACTION_SAVE_SUMMARY,
        )
        return {"proposed": True}

    def _unknown_numbers(self, text: str, known: set[str]) -> list[str]:
        """The numbers written in `text` that no tool result of this message gave."""
        body = LIST_MARKER.sub("", text)
        unknown = _unknown(body, known)
        if unknown:
            # Only now is the index read: a text with no unknown number costs nothing.
            body = _without_versions(body, self._tools.handbook_versions())
            unknown = _unknown(body, known)
        return unknown

    def _search_handbook(self, request: _Request, query: str) -> dict:
        chunks = self._tools.search_handbook(query, request.report.retrieved_handbook)
        for chunk in chunks:
            source = HandbookSource(
                doc_id=chunk.doc_id,
                title=chunk.title,
                section=chunk.section,
                version=chunk.version,
            )
            if source not in request.handbook_sources:
                request.handbook_sources.append(source)
        if request.report.content is not None:
            request.report.content.handbook_chunks.extend(chunk.text for chunk in chunks)
        return {
            "chunks": [
                chunk.model_dump(include={"title", "section", "version", "text"})
                for chunk in chunks
            ]
        }

    def _check(self, state: _State, runtime: Runtime[_Request]) -> _State:
        unknown = self._unknown_numbers(state["text"], runtime.context.numbers)
        if not unknown:
            return {"reply": state["text"]}
        if state.get("rewritten"):
            return {"reply": NUMBERS_MESSAGE}
        text = REWRITE_PROMPT.format(numbers=", ".join(unknown))
        return {
            "messages": [*state["messages"], {"role": "user", "content": [{"text": text}]}],
            "rewritten": True,
        }
