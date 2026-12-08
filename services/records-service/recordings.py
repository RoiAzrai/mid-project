"""Session recordings: upload finished, transcript and playback. All for the owner only."""

import json
from typing import Literal

from fastapi import Depends, FastAPI, HTTPException, Request
from pydantic import BaseModel

from access import THERAPIST_ONLY, require_patient
from db import PROCESSING, utc_now
from notes import Note, find_note
from transcript import speaker_turns


class Segment(BaseModel):
    speaker: Literal[1, 2]
    start_seconds: float
    text: str


class Transcript(BaseModel):
    note_id: str
    segments: list[Segment]


class AudioUrl(BaseModel):
    url: str
    expires_in_seconds: int


def register(app: FastAPI) -> None:
    @app.post("/patients/{patient_id}/notes/{note_id}/uploaded", dependencies=THERAPIST_ONLY)
    def upload_finished(
        note_id: str, request: Request, patient: dict = Depends(require_patient)
    ) -> Note:
        note = find_note(request, patient["patient_id"], note_id)
        if note["type"] != "audio":
            raise HTTPException(409, "Only a recording is transcribed")
        if note["status"] == "uploaded":
            if not request.app.state.storage.exists(note["s3_key"]):
                raise HTTPException(409, "The file has not been uploaded")
            # processing puts the note in the poller's index; the poller finds the consents
            # by therapist_id.
            request.app.state.db.advance_audio_note(
                patient["therapist_id"],
                note,
                "uploaded",
                {
                    "status": "transcribing",
                    "processing": PROCESSING,
                    "stage_started_at": utc_now(),
                    "therapist_id": patient["therapist_id"],
                },
            )
            # Read again: a repeat of this request may have moved the note first.
            note = find_note(request, patient["patient_id"], note_id)
        if note["status"] != "transcribing":
            raise HTTPException(409, "The upload of this recording is already handled")
        return note

    @app.get("/patients/{patient_id}/notes/{note_id}/transcript", dependencies=THERAPIST_ONLY)
    def read_transcript(
        note_id: str, request: Request, patient: dict = Depends(require_patient)
    ) -> Transcript:
        note = find_note(request, patient["patient_id"], note_id)
        key = note.get("transcript_key")  # only a transcribed recording has one
        raw = request.app.state.storage.read(key) if key else None
        if raw is None:
            raise HTTPException(409, "There is no transcript")
        return Transcript(note_id=note_id, segments=speaker_turns(json.loads(raw)))

    @app.get("/patients/{patient_id}/notes/{note_id}/audio-url", dependencies=THERAPIST_ONLY)
    def read_audio_url(
        note_id: str, request: Request, patient: dict = Depends(require_patient)
    ) -> AudioUrl:
        note = find_note(request, patient["patient_id"], note_id)
        storage = request.app.state.storage
        key = note.get("s3_key") if note["type"] == "audio" else None
        if not key or not storage.exists(key):
            raise HTTPException(409, "There is no recording")
        return AudioUrl(
            url=storage.download_url(key),
            expires_in_seconds=request.app.state.settings.download_url_ttl_seconds,
        )
