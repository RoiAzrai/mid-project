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

    @field_validator("messages")
    @classmethod
    def check_last_is_the_user(cls, messages: list[ChatMessage]) -> list[ChatMessage]:
        if messages[-1].role != "user":
            raise ValueError("the last message must be from the user")
        return messages


class AssistantReply(_Strict):
    reply: str = Field(repr=False)
    # Set only when a brief was made. The brief is the saved one, never the model's wording.
    patient_id: str | None
    brief: Brief | None = Field(repr=False)
    handbook_sources: list[HandbookSource]
