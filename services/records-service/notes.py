"""Notes: written notes, PDF and audio uploads, approval and publishing."""

import re
import secrets
from datetime import UTC, datetime, timedelta
from typing import Literal

from fastapi import Depends, FastAPI, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field, StrictBool, field_validator, model_validator

from access import THERAPIST_ONLY, require_patient
from auth import Principal, require_role
from db import IN_FLIGHT, utc_now

NoteType = Literal["written", "pdf", "audio"]
NoteStatus = Literal[
    "uploaded", "transcribing", "summarizing", "draft", "approved", "failed", "withdrawn"
]
FailedStage = Literal["transcription", "summary"]
ErrorCode = Literal[
    "transcribe_failed", "transcribe_timeout", "no_speech", "summary_failed", "summary_invalid"
]

# Allowed upload content types, with the extension used in the S3 key.
UPLOAD_TYPES = {
    "pdf": {"application/pdf": "pdf"},
    "audio": {
        "audio/mpeg": "mp3",
        "audio/mp4": "m4a",
        "audio/wav": "wav",
        "audio/webm": "webm",
        "audio/ogg": "ogg",
        "audio/x-m4a": "m4a",
        "audio/amr": "amr",
    },
}
NOTE_ID = re.compile(r"\d{8}T\d{12}Z-[0-9a-f]{16}")
MAX_TEXT_LENGTH = 20_000  # keeps an item well under DynamoDB's 400 KB
# An appointment id is the appointments-service slot id: its UTC start time.
SLOT_ID = re.compile(r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z")


def check_slot_id(value: str) -> str:
    if not SLOT_ID.fullmatch(value):
        raise ValueError("appointment_id must look like 2026-12-01T07:00:00Z")
    datetime.fromisoformat(value)  # a real date and time
    return value


class WrittenNoteIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    text: str = Field(min_length=1, max_length=MAX_TEXT_LENGTH)
    homework: str | None = Field(None, max_length=MAX_TEXT_LENGTH)


class NewNoteIn(WrittenNoteIn):
    # No from_brief (decision 49): a new note is never marked as saved from a brief, so a body that
    # sends it is 422 (extra="forbid"). Legacy notes that carry the mark are still read as stored.
    # Required (decision 49): every new summary is linked to the meeting it is for. Format only: the
    # server does not ask appointments-service, so an unknown slot is stored and closes nothing.
    appointment_id: str

    @field_validator("appointment_id")
    @classmethod
    def check_appointment_id(cls, value: str) -> str:
        return check_slot_id(value)


class UploadIn(BaseModel):
    # No file name: the S3 key is built by the server.
    model_config = ConfigDict(extra="forbid")

    type: Literal["pdf", "audio"]
    content_type: str
    appointment_id: str | None = None

    @field_validator("appointment_id")
    @classmethod
    def check_appointment_id(cls, value: str | None) -> str | None:
        return value if value is None else check_slot_id(value)

    @model_validator(mode="after")
    def check_type_fields(self) -> "UploadIn":
        if self.content_type not in UPLOAD_TYPES[self.type]:
            raise ValueError(f"content_type not allowed for {self.type}")
        if (self.type == "audio") != (self.appointment_id is not None):
            raise ValueError("appointment_id is required for audio and not allowed for pdf")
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
    edited_at: str | None = None  # written notes only: when the text was last changed
    # Saved from a brief, so it is AI text: ai-service never indexes it or cites it.
    from_brief: bool = False
    # The meeting: recordings and every new written note carry it; only PDFs and legacy written notes are null.
    # The poller's own attributes are stored but never returned.
    appointment_id: str | None = None
    attempt: int | None = None
    failed_stage: FailedStage | None = None
    error_code: ErrorCode | None = None
    files_deleted_at: str | None = None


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
    # A deleted note is gone for every route, even while its files are being removed.
    if item is None or "deleted_at" in item:
        raise HTTPException(404, "Note not found")
    return item


def brief_cites(brief: dict, note_id: str) -> bool:
    return any(
        source["note_id"] == note_id
        for sentence in brief.get("record_sentences", [])
        for source in sentence.get("sources", [])
    )


def clear_brief_citing(request: Request, patient: dict, note_id: str) -> None:
    """Removes the saved brief if one of its sentences cites this note.

    A brief that is saved again meanwhile is read again, so it is never removed unchecked.
    """
    db = request.app.state.db
    therapist_id, patient_id = patient["therapist_id"], patient["patient_id"]
    while True:
        brief = (db.get_patient(therapist_id, patient_id) or {}).get("brief")
        if brief is None or not brief_cites(brief, note_id):
            return
        if db.remove_brief(therapist_id, patient_id, brief):
            return


def has_recording(request: Request, patient_id: str, appointment_id: str) -> bool:
    """One recording per appointment. A failed or withdrawn one does not count. Written notes never do."""
    form_lifetime = timedelta(seconds=request.app.state.settings.upload_url_ttl_seconds)
    for item in request.app.state.db.list_notes(patient_id):
        if (
            item["type"] != "audio"
            or item.get("appointment_id") != appointment_id
            or item["status"] in ("failed", "withdrawn")
        ):
            continue
        # An upload that never happened stops counting once its form has expired.
        if (
            item["status"] != "uploaded"
            or datetime.now(UTC) < datetime.fromisoformat(item["created_at"]) + form_lifetime
            or request.app.state.storage.exists(item["s3_key"])
        ):
            return True
    return False


def register(app: FastAPI) -> None:
    @app.post("/patients/{patient_id}/notes", status_code=201, dependencies=THERAPIST_ONLY)
    def create_written_note(
        body: NewNoteIn, request: Request, patient: dict = Depends(require_patient)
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
            if has_recording(request, note.patient_id, body.appointment_id):
                raise HTTPException(409, "The appointment already has a recording")
            note.appointment_id, note.attempt = body.appointment_id, 1
            db.put_audio_note(patient["therapist_id"], to_item(note))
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
        if note["type"] == "pdf":
            if not request.app.state.storage.exists(note["s3_key"]):
                raise HTTPException(409, "The file has not been uploaded")
            if note["status"] == "approved":
                return note
            return request.app.state.db.update_note(
                note["patient_id"], note["sk"], "status", "approved"
            )
        if note["type"] == "audio" and note["status"] == "draft":
            # No consent check: the recording was confirmed, and that is final.
            request.app.state.db.update_recording(note, {"status": "approved"})
            note = find_note(request, patient["patient_id"], note_id)
        # A written note is created approved, so it is returned unchanged.
        if note["status"] != "approved":
            raise HTTPException(409, "Only a ready summary can be approved")
        return note

    @app.put("/patients/{patient_id}/notes/{note_id}/publish", dependencies=THERAPIST_ONLY)
    def publish_note(
        note_id: str,
        body: PublishIn,
        request: Request,
        patient: dict = Depends(require_patient),
    ) -> Note:
        note = find_note(request, patient["patient_id"], note_id)
        # PDF files are never published (FR9). For audio only the summary is: PatientNote has
        # no file key, and the recording and transcript routes are for the owner only.
        if body.published and (note["type"] == "pdf" or note["status"] != "approved"):
            raise HTTPException(409, "Only an approved note or summary can be published")
        return request.app.state.db.update_note(
            note["patient_id"], note["sk"], "published", body.published
        )

    @app.patch("/patients/{patient_id}/notes/{note_id}", dependencies=THERAPIST_ONLY)
    def edit_note(
        note_id: str,
        body: WrittenNoteIn,
        request: Request,
        patient: dict = Depends(require_patient),
    ) -> Note:
        note = find_note(request, patient["patient_id"], note_id)
        # Only what the therapist typed: a recording summary and a PDF are never edited.
        if note["type"] != "written":
            raise HTTPException(409, "Only a written note can be edited")
        clear_brief_citing(request, patient, note_id)
        updated = request.app.state.db.edit_written_note(note, body.model_dump())
        if updated is None:
            raise HTTPException(409, "The note changed meanwhile, try again")
        return Note(**updated)

    @app.delete("/patients/{patient_id}/notes/{note_id}", dependencies=THERAPIST_ONLY)
    def delete_note(
        note_id: str, request: Request, patient: dict = Depends(require_patient)
    ) -> dict:
        note = find_note(request, patient["patient_id"], note_id)
        if note["status"] in IN_FLIGHT:
            raise HTTPException(409, "The recording is still being processed")
        clear_brief_citing(request, patient, note_id)
        db = request.app.state.db
        # A written note has no files, so its row goes at once. Otherwise the poller removes the
        # files first and the row after them; until then the note is hidden everywhere.
        if note["type"] == "written":
            deleted = db.delete_written(note)
        else:
            deleted = db.mark_deleted(note)
        if not deleted:
            raise HTTPException(409, "The note changed meanwhile, try again")
        return {"note_id": note["note_id"], "deleted": True}
