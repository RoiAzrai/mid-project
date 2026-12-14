"""The JSON between records-service and ai-service. Both sides reject unknown fields."""

from typing import Annotated, Literal

from pydantic import AfterValidator, BaseModel, ConfigDict, Field, field_validator


def _one_line(value: str) -> str:
    if value.splitlines() != [value]:
        raise ValueError("line breaks are not allowed")
    return value


HomeworkTask = Annotated[str, Field(min_length=1, max_length=500), AfterValidator(_one_line)]


class _Strict(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)


class Turn(_Strict):
    speaker: int = Field(ge=1, le=2)
    text: str = Field(min_length=1)


class SummaryRequest(_Strict):
    # It goes to the log and the trace as it is, so it cannot carry free text.
    note_id: str = Field(pattern=r"^[0-9A-Za-z_-]{1,64}$")
    transcript: list[Turn] = Field(min_length=1)


class Summary(_Strict):
    summary: str = Field(min_length=1, max_length=20_000)
    homework: list[HomeworkTask] = Field(max_length=20)


# The pre-session brief, as records-service stores it.


class RecordSource(_Strict):
    note_id: str
    note_date: str


class HandbookSource(_Strict):
    doc_id: str = Field(min_length=1, max_length=200)
    title: str = Field(min_length=1, max_length=200)
    section: str = Field(min_length=1, max_length=200)
    version: str = Field(min_length=1, max_length=20)


class RecordSentence(_Strict):
    text: str = Field(min_length=1, max_length=500)
    sources: list[RecordSource] = Field(min_length=1, max_length=10)


class Suggestion(_Strict):
    text: str = Field(min_length=1, max_length=500)
    sources: list[HandbookSource] = Field(min_length=1, max_length=10)


class Brief(_Strict):
    status: Literal["ok", "not_enough_information"]
    generated_at: str
    prompt_version: Literal["brief-v1"]
    record_sentences: list[RecordSentence] = Field(max_length=12)
    suggestions: list[Suggestion] = Field(max_length=3)


# The assistant. The request is stateless: the caller sends the recent messages.


class ChatMessage(_Strict):
    role: Literal["user", "assistant"]
    content: str = Field(min_length=1, max_length=2000, repr=False)  # never in a log


class AssistantRequest(_Strict):
    # The most messages is a setting (ASSISTANT_MAX_MESSAGES), so the route checks it.
    messages: list[ChatMessage] = Field(min_length=1)
    # A random id the browser makes for one conversation. A proposal is confirmed only with the id
    # it was made under. Without it the assistant makes no proposal.
    session_id: str | None = Field(None, pattern=r"^[0-9A-Za-z_-]{8,64}$")

    @field_validator("messages")
    @classmethod
    def check_last_is_the_user(cls, messages: list[ChatMessage]) -> list[ChatMessage]:
        if messages[-1].role != "user":
            raise ValueError("the last message must be from the user")
        return messages


MAX_NAMED_PATIENTS = 12


class NamedPatient(_Strict):
    patient_id: str
    display_name: str = Field(repr=False)  # never in a log or a traceback


class ProposalCard(_Strict):
    """A proposed save, shown with Confirm and Cancel buttons. Code builds it, never the model."""

    proposal_id: str
    card_text: str = Field(repr=False)  # the full text to be saved: clinical
    action: str


MAX_MISSING_SUMMARIES = 10


class MissingSummaryItem(_Strict):
    """A past meeting without a summary. Code builds it from the week tool's result, never the model."""

    patient_name: str = Field(repr=False)
    when: str


class AssistantReply(_Strict):
    reply: str = Field(repr=False)
    # Set only when a brief was made. The brief is the saved one, never the model's wording.
    patient_id: str | None
    brief: Brief | None = Field(repr=False)
    handbook_sources: list[HandbookSource]
    # The therapist's patients named in the reply or the question. Code fills it, never the model.
    patients: list[NamedPatient] = Field(default_factory=list, max_length=MAX_NAMED_PATIENTS)
    # Set only when the assistant proposed a save. Nothing is saved until the confirm route runs.
    proposal: ProposalCard | None = None
    # Past meetings without a summary, from the week tool's result: a "write a summary" button each.
    missing_summaries: list[MissingSummaryItem] = Field(default_factory=list, max_length=MAX_MISSING_SUMMARIES)
