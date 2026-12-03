"""Notes: written notes, PDF and audio uploads, approval and publishing."""

import re
import secrets
from datetime import UTC, datetime
from typing import Literal

from fastapi import Depends, FastAPI, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field, StrictBool, model_validator

from access import THERAPIST_ONLY, require_patient
from auth import Principal, require_role
from db import utc_now

NoteType = Literal["written", "pdf", "audio"]
NoteStatus = Literal["uploaded", "transcribing", "draft", "approved"]

# Allowed upload content types, with the extension used in the S3 key.
UPLOAD_TYPES = {
    "pdf": {"application/pdf": "pdf"},
    "audio": {
        "audio/mpeg": "mp3",
        "audio/mp4": "m4a",
        "audio/wav": "wav",
        "audio/webm": "webm",
        "audio/ogg": "ogg",
    },
}
NOTE_ID = re.compile(r"\d{8}T\d{12}Z-[0-9a-f]{16}")
MAX_TEXT_LENGTH = 20_000  # keeps an item well under DynamoDB's 400 KB


class WrittenNoteIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    text: str = Field(min_length=1, max_length=MAX_TEXT_LENGTH)
    homework: str | None = Field(None, max_length=MAX_TEXT_LENGTH)


class UploadIn(BaseModel):
    # No file name: the S3 key is built by the server.
    model_config = ConfigDict(extra="forbid")

    type: Literal["pdf", "audio"]
    content_type: str

    @model_validator(mode="after")
    def check_content_type(self) -> "UploadIn":
        if self.content_type not in UPLOAD_TYPES[self.type]:
            raise ValueError(f"content_type not allowed for {self.type}")
        return self


class PublishIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    published: StrictBool


class Note(BaseModel):
    note_id: str
    patient_id: str
    type: NoteType
    status: NoteStatus
    text: str | None = None
    homework: str | None = None
    s3_key: str | None = None
    published: bool = False  # notes are private until the therapist publishes them
    created_at: str
    updated_at: str


class PatientNote(BaseModel):
    """What the patient sees: no file key and no workflow fields."""

    note_id: str
    patient_id: str
    type: NoteType
    text: str | None = None
    homework: str | None = None
    created_at: str


class Upload(BaseModel):
    url: str
    fields: dict[str, str]


class NoteUpload(BaseModel):
    note: Note
    upload: Upload


def new_note(patient_id: str, note_type: NoteType, status: NoteStatus, **fields) -> Note:
    stamp = datetime.now(UTC).strftime("%Y%m%dT%H%M%S%fZ")
    now = utc_now()
    return Note(
        note_id=f"{stamp}-{secrets.token_hex(8)}",
        patient_id=patient_id,
        type=note_type,
        status=status,
        created_at=now,
        updated_at=now,
        **fields,
    )


def sort_key(note_id: str) -> str:
    """The URL note id is <timestamp>-<random>; the table sort key is <timestamp>#<random>."""
    return note_id.replace("-", "#")


def to_item(note: Note) -> dict:
    return {"sk": sort_key(note.note_id), **note.model_dump()}


def find_note(request: Request, patient_id: str, note_id: str) -> dict:
    # The lookup is inside this patient's partition: another patient's note id is not found.
    item = None
    if NOTE_ID.fullmatch(note_id):
        item = request.app.state.db.get_note(patient_id, sort_key(note_id))
    if item is None:
        raise HTTPException(404, "Note not found")
    return item


def register(app: FastAPI) -> None:
    @app.post("/patients/{patient_id}/notes", status_code=201, dependencies=THERAPIST_ONLY)
    def create_written_note(
        body: WrittenNoteIn, request: Request, patient: dict = Depends(require_patient)
    ) -> Note:
        note = new_note(patient["patient_id"], "written", "approved", **body.model_dump())
        request.app.state.db.put_note(to_item(note))
        return note

    @app.post("/patients/{patient_id}/notes/upload", status_code=201, dependencies=THERAPIST_ONLY)
    def create_upload(
        body: UploadIn, request: Request, patient: dict = Depends(require_patient)
    ) -> NoteUpload:
        settings, db = request.app.state.settings, request.app.state.db
        note = new_note(patient["patient_id"], body.type, "uploaded")
        extension = UPLOAD_TYPES[body.type][body.content_type]
        note.s3_key = f"{body.type}/{note.patient_id}/{note.note_id}.{extension}"
        if body.type == "audio":
            if not db.put_audio_note(patient["therapist_id"], to_item(note)):
                raise HTTPException(409, "Recording consent is required from both sides")
            max_bytes = settings.max_audio_bytes
        else:
            db.put_note(to_item(note))
            max_bytes = settings.max_pdf_bytes
        form = request.app.state.storage.upload_form(note.s3_key, body.content_type, max_bytes)
        return NoteUpload(note=note, upload=form)

    @app.get("/patients/{patient_id}/notes", response_model=None)
    def list_notes(
        request: Request,
        patient: dict = Depends(require_patient),
        principal: Principal = Depends(require_role("therapist", "patient")),
    ) -> list[Note] | list[PatientNote]:
        items = request.app.state.db.list_notes(patient["patient_id"])
        if principal.role == "therapist":
            return [Note(**item) for item in items]
        return [PatientNote(**item) for item in items if item["published"]]

    @app.get("/patients/{patient_id}/notes/{note_id}", dependencies=THERAPIST_ONLY)
    def read_note(
        note_id: str, request: Request, patient: dict = Depends(require_patient)
    ) -> Note:
        return find_note(request, patient["patient_id"], note_id)

    @app.post("/patients/{patient_id}/notes/{note_id}/approve", dependencies=THERAPIST_ONLY)
    def approve_note(
        note_id: str, request: Request, patient: dict = Depends(require_patient)
    ) -> Note:
        note = find_note(request, patient["patient_id"], note_id)
        # Audio is approved only after transcription (M7).
        if note["type"] != "pdf":
            raise HTTPException(409, "Only a PDF note can be approved")
        if not request.app.state.storage.exists(note["s3_key"]):
            raise HTTPException(409, "The file has not been uploaded")
        if note["status"] == "approved":
            return note
        return request.app.state.db.update_note(
            note["patient_id"], note["sk"], "status", "approved"
        )

    @app.put("/patients/{patient_id}/notes/{note_id}/publish", dependencies=THERAPIST_ONLY)
    def publish_note(
        note_id: str,
        body: PublishIn,
        request: Request,
        patient: dict = Depends(require_patient),
    ) -> Note:
        note = find_note(request, patient["patient_id"], note_id)
        # PDF and audio files are never published (FR9).
        if body.published and (note["type"], note["status"]) != ("written", "approved"):
            raise HTTPException(409, "Only an approved written note can be published")
        return request.app.state.db.update_note(
            note["patient_id"], note["sk"], "published", body.published
        )
