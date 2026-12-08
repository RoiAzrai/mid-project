"""The calls to records-service, always with the caller's own token.

Nothing here logs, and no error carries a token or a request or response body.
"""

import re
from typing import TypeVar

import httpx
from pydantic import BaseModel, TypeAdapter, ValidationError

from config import Settings

T = TypeVar("T")

# It becomes part of the URL path, so it cannot hold "/", "." or "?".
PATIENT_ID = re.compile(r"[0-9A-Za-z_-]{1,64}")


class Patient(BaseModel):
    """Only the fields ai-service uses: the name is not among them."""

    patient_id: str
    focus_topics: list[str]


class Note(BaseModel):
    note_id: str
    type: str
    status: str
    text: str | None = None
    homework: str | None = None
    created_at: str
    updated_at: str


class RecordsError(Exception):
    """The call failed. `status` is what records-service answered, or None without an answer."""

    def __init__(self, status: int | None = None):
        super().__init__(f"records-service call failed (status={status})")
        self.status = status


class RecordsClient:
    def __init__(self, settings: Settings, transport: httpx.BaseTransport | None = None):
        self._configured = bool(settings.records_url)
        self._max_tries = settings.service_max_tries
        self._client = httpx.Client(
            base_url=settings.records_url or "",
            timeout=settings.service_timeout_seconds,
            transport=transport,
        )

    def get_patient(self, token: str, patient_id: str) -> Patient:
        return self._parse(Patient, self._send("GET", token, patient_id))

    def list_notes(self, token: str, patient_id: str) -> list[Note]:
        return self._parse(list[Note], self._send("GET", token, patient_id, "/notes"))

    def save_brief(self, token: str, patient_id: str, brief: dict) -> None:
        # A PUT replaces the saved brief, so sending it again is safe.
        self._send("PUT", token, patient_id, "/brief", json=brief)

    def _send(
        self, method: str, token: str, patient_id: str, suffix: str = "", json: dict | None = None
    ) -> bytes:
        """The body of a 200. A 5xx, a timeout or no connection is tried again; nothing else is."""
        if not PATIENT_ID.fullmatch(patient_id):
            raise RecordsError(403)  # what records-service says about a patient that is not yours
        if not self._configured:
            raise RecordsError()
        for _ in range(self._max_tries):
            status = None
            try:
                response = self._client.request(
                    method,
                    f"/patients/{patient_id}{suffix}",
                    json=json,
                    headers={"Authorization": f"Bearer {token}"},
                )
            except httpx.TransportError:  # includes every timeout
                pass
            else:
                if response.status_code == 200:
                    return response.content
                status = response.status_code
                if not response.is_server_error:
                    break
        raise RecordsError(status)

    def _parse(self, shape: type[T], content: bytes) -> T:
        try:
            return TypeAdapter(shape).validate_json(content)
        except ValidationError:
            # The error quotes the response, so it goes no further than this.
            raise RecordsError(200) from None
