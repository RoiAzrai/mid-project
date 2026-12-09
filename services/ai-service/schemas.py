"""The JSON between records-service and ai-service. Both sides reject unknown fields."""

from typing import Annotated

from pydantic import AfterValidator, BaseModel, ConfigDict, Field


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
