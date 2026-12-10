"""The saved pre-session brief: one per patient, on the patient item. It is not a note.

ai-service writes it with the therapist's token, and the therapist may delete it. The brief holds
patient text: never log it.
"""

import re
from datetime import datetime
from typing import Annotated, Literal

from fastapi import Depends, FastAPI, HTTPException, Request
from pydantic import AfterValidator, BaseModel, ConfigDict, Field, model_validator

from access import THERAPIST_ONLY, require_patient
from notes import NOTE_ID


def _formatted(pattern: str, example: str):
    """A string of exactly this shape that is also a real date or time."""

    def check(value: str) -> str:
        if not re.fullmatch(pattern, value):
            raise ValueError(f"must look like {example}")
        datetime.fromisoformat(value)
        return value

    return AfterValidator(check)


UtcSecond = Annotated[
    str,
    _formatted(r"[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z", "2026-12-01T07:00:00Z"),
]
Day = Annotated[str, _formatted(r"[0-9]{4}-[0-9]{2}-[0-9]{2}", "2026-12-01")]
ShortText = Annotated[str, Field(min_length=1, max_length=200)]
SentenceText = Annotated[str, Field(min_length=1, max_length=500)]


class Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")


class RecordSource(Strict):
    # The note is not looked up: it may be gone by the time the brief is read.
    note_id: str = Field(pattern=f"^{NOTE_ID.pattern}$")
    note_date: Day


class HandbookSource(Strict):
    doc_id: ShortText
    title: ShortText
    section: ShortText
    version: str = Field(min_length=1, max_length=20)


class RecordSentence(Strict):
    text: SentenceText
    sources: list[RecordSource] = Field(min_length=1, max_length=10)


class Suggestion(Strict):
    text: SentenceText
    sources: list[HandbookSource] = Field(min_length=1, max_length=10)


class Brief(Strict):
    status: Literal["ok", "not_enough_information"]
    generated_at: UtcSecond
    prompt_version: Literal["brief-v1"]
    record_sentences: list[RecordSentence] = Field(max_length=12)
    suggestions: list[Suggestion] = Field(max_length=3)

    @model_validator(mode="after")
    def check_empty(self) -> "Brief":
        if self.status == "not_enough_information" and (self.record_sentences or self.suggestions):
            raise ValueError("not_enough_information has no sentences and no suggestions")
        return self


def register(app: FastAPI) -> None:
    @app.get("/patients/{patient_id}/brief", dependencies=THERAPIST_ONLY)
    def read_brief(patient: dict = Depends(require_patient)) -> Brief:
        if "brief" not in patient:
            raise HTTPException(404, "No brief saved")
        return patient["brief"]

    @app.put("/patients/{patient_id}/brief", dependencies=THERAPIST_ONLY)
    def save_brief(
        body: Brief, request: Request, patient: dict = Depends(require_patient)
    ) -> Brief:
        request.app.state.db.set_brief(
            patient["therapist_id"], patient["patient_id"], body.model_dump()
        )
        return body

    @app.delete("/patients/{patient_id}/brief", dependencies=THERAPIST_ONLY)
    def delete_brief(request: Request, patient: dict = Depends(require_patient)) -> dict:
        if "brief" not in patient:
            raise HTTPException(404, "No brief saved")
        request.app.state.db.delete_brief(patient["therapist_id"], patient["patient_id"])
        return {"patient_id": patient["patient_id"], "deleted": True}
