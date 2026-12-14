"""The calls to records-service, always with the caller's own token.

Nothing here logs, and no error carries a token or a request or response body.
"""

import re

import httpx
from pydantic import BaseModel, Field

from config import Settings
from service_client import ServiceClient, ServiceError

# It becomes part of the URL path, so it cannot hold "/", "." or "?".
PATIENT_ID = re.compile(r"[0-9A-Za-z_-]{1,64}")


class Patient(BaseModel):
    """Only the fields the brief uses: the name is not among them."""

    patient_id: str
    focus_topics: list[str]


class PatientName(BaseModel):
    """Only for the assistant's tools, to name a patient to their own therapist."""

    patient_id: str
    display_name: str = Field(repr=False)  # never in a log or a traceback
    gender: str | None = None  # the only profile field besides the name that list_patients gives the model


class Note(BaseModel):
    note_id: str
    type: str
    status: str
    text: str | None = None
    homework: str | None = None
    created_at: str
    updated_at: str
    from_brief: bool = False  # saved from a brief: AI text, never a source


class RecordedNote(BaseModel):
    """The only note fields the week tool reads: never the text, the homework or the file."""

    type: str
    status: str
    appointment_id: str | None = None
    from_brief: bool = False  # AI text saved from a brief: it never closes a meeting


class SourceNote(BaseModel):
    """What list_patient_sources and the summary tool read of a note. The file key is not here."""

    note_id: str
    type: str
    status: str
    text: str | None = Field(None, repr=False)
    created_at: str
    published: bool = False
    from_brief: bool = False
    files_deleted_at: str | None = None


class SavedBrief(BaseModel):
    """Only when the saved brief was made. Never its text."""

    generated_at: str


class ClinicFile(BaseModel):
    """A handbook file's listing: no content, no internal id."""

    name: str
    title: str
    version: str
    size: int
    uploaded_at: str
    uploaded_by: str


class RecordsError(ServiceError):
    service = "records-service"


class RecordsClient(ServiceClient):
    error = RecordsError

    def __init__(self, settings: Settings, transport: httpx.BaseTransport | None = None):
        super().__init__(settings, settings.records_url, transport)

    def list_patients(self, token: str) -> list[PatientName]:
        """The caller's own patients: records-service takes the therapist from the token."""
        return self._parse(list[PatientName], self._request("GET", token, "/patients"))

    def get_patient(self, token: str, patient_id: str) -> Patient:
        return self._parse(Patient, self._send("GET", token, patient_id))

    def list_notes(self, token: str, patient_id: str) -> list[Note]:
        return self._parse(list[Note], self._send("GET", token, patient_id, "/notes"))

    def list_recordings(self, token: str, patient_id: str) -> list[RecordedNote]:
        return self._parse(list[RecordedNote], self._send("GET", token, patient_id, "/notes"))

    def list_source_notes(self, token: str, patient_id: str) -> list[SourceNote]:
        return self._parse(list[SourceNote], self._send("GET", token, patient_id, "/notes"))

    def get_saved_brief(self, token: str, patient_id: str) -> SavedBrief | None:
        """When the saved brief was made, or None when there is none."""
        try:
            return self._parse(SavedBrief, self._send("GET", token, patient_id, "/brief"))
        except RecordsError as exc:
            if exc.status == 404:
                return None
            raise

    def list_clinic_files(self, token: str) -> list[ClinicFile]:
        return self._parse(list[ClinicFile], self._request("GET", token, "/clinic/files"))

    def save_brief(self, token: str, patient_id: str, brief: dict) -> None:
        # A PUT replaces the saved brief, so sending it again is safe.
        self._send("PUT", token, patient_id, "/brief", json=brief)

    def create_summary_note(
        self, token: str, patient_id: str, text: str, homework: str | None
    ) -> None:
        """A written, approved note of the caller's own patient. Sent once, never retried.

        `from_brief` is how records-service marks AI text: it is never indexed or cited as a source.
        """
        body = {"text": text, "homework": homework, "from_brief": True}
        self._send("POST", token, patient_id, "/notes", json=body)

    def _send(
        self, method: str, token: str, patient_id: str, suffix: str = "", json: dict | None = None
    ) -> bytes:
        if not PATIENT_ID.fullmatch(patient_id):
            raise RecordsError(403)  # what records-service says about a patient that is not yours
        return self._request(method, token, f"/patients/{patient_id}{suffix}", json=json)
