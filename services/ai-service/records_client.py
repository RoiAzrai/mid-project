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

    def save_brief(self, token: str, patient_id: str, brief: dict) -> None:
        # A PUT replaces the saved brief, so sending it again is safe.
        self._send("PUT", token, patient_id, "/brief", json=brief)

    def _send(
        self, method: str, token: str, patient_id: str, suffix: str = "", json: dict | None = None
    ) -> bytes:
        if not PATIENT_ID.fullmatch(patient_id):
            raise RecordsError(403)  # what records-service says about a patient that is not yours
        return self._request(method, token, f"/patients/{patient_id}{suffix}", json=json)
