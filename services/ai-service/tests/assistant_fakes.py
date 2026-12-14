"""Fake records and appointments services for the assistant tools. All content is fictional."""

import json
from datetime import UTC, datetime

import httpx
import jwt
from brief_api_fakes import therapist_token
from rag_fakes import SLEEP, note

OWNER = "dev-t1"
OTHER = "dev-t2"
TOKEN = therapist_token(OWNER)
OTHER_TOKEN = therapist_token(OTHER)
# Fictional, and marked so a test can tell whether one reached a log or an error.
DANA_LEVI = "דנה לוידמיוני"
DANA_COHEN = "דנה כהןדמיוני"
YOAV = "יואב דמיוני"
NOAM = "נועם בדוי"  # the other therapist's patient


def slot(start_time: str, patient_id: str | None = None, status: str | None = None) -> dict:
    """A slot as the therapist gets it from appointments-service."""
    item = {
        "slot_id": start_time,
        "start_time": start_time,
        "end_time": start_time,
        "status": status or ("booked" if patient_id else "free"),
        "published": True,
        "patient_id": patient_id,
    }
    return item


class Services:
    """records-service and appointments-service: each token reaches only its own therapist's data.

    `fail` maps a call such as "GET /slots" to a status or an exception.
    """

    def __init__(self, *, patients: dict | None = None, slots: list | None = None):
        self.patients = patients or {
            OWNER: {"P1": DANA_LEVI, "P2": DANA_COHEN, "P3": YOAV},
            OTHER: {"P9": NOAM},
        }
        self.slots = {OWNER: slots or []}
        self.notes = [note(text=SLEEP)]
        # Recordings per patient id, as records-service returns them. None means `notes`.
        self.patient_notes: dict[str, list[dict]] = {}
        # The saved brief per patient id, as records-service returns it; none means 404.
        self.briefs: dict[str, dict] = {}
        self.clinic_files: list[dict] = []
        self.fail: dict[str, int | Exception] = {}
        self.requests: list[httpx.Request] = []
        self.saved: list[dict] = []
        # The notes written with POST /patients/{id}/notes, with the token that wrote them.
        self.created_notes: list[dict] = []
        self.transport = httpx.MockTransport(self._handle)

    def calls(self) -> list[str]:
        return [f"{r.method} {r.url.path}" for r in self.requests]

    def _handle(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        path = request.url.path
        outcome = self.fail.get(f"{request.method} {path}")
        if isinstance(outcome, Exception):
            raise outcome
        if outcome is not None:
            return httpx.Response(outcome, json={"detail": f"upstream {YOAV}"})
        token = request.headers.get("authorization", "").removeprefix("Bearer ")
        therapist = jwt.decode(token, options={"verify_signature": False})["sub"]
        if path == "/slots":
            assert request.url.host == "appointments.test"
            low, high = request.url.params["from"], request.url.params["to"]
            own = self.slots.get(therapist, [])
            return httpx.Response(200, json=[s for s in own if low <= s["start_time"] <= high])
        if path.startswith("/therapist/patients/"):
            assert request.url.host == "appointments.test"
            patient_id = path.split("/")[3]
            own = self.slots.get(therapist, [])
            return httpx.Response(
                200,
                json=[
                    {"start_time": s["start_time"], "status": s["status"]}
                    for s in own
                    if s["patient_id"] == patient_id
                ],
            )
        assert request.url.host == "records.test"
        if path == "/clinic/files":
            return httpx.Response(200, json=self.clinic_files)
        own = self.patients.get(therapist, {})
        if path == "/patients":
            return httpx.Response(200, json=[self._patient(i, name) for i, name in own.items()])
        patient_id, _, suffix = path.removeprefix("/patients/").partition("/")
        if patient_id not in own:
            return httpx.Response(403, json={"detail": "Forbidden"})
        if not suffix:
            return httpx.Response(200, json=self._patient(patient_id, own[patient_id]))
        if suffix == "notes" and request.method == "POST":
            self.created_notes.append(
                {"token": token, "patient_id": patient_id, **json.loads(request.content)}
            )
            return httpx.Response(201, json={"note_id": "created"})
        if suffix == "notes":
            if patient_id in self.patient_notes:
                return httpx.Response(200, json=self.patient_notes[patient_id])
            return httpx.Response(200, json=[item.model_dump() for item in self.notes])
        if suffix == "brief" and request.method == "GET":
            if patient_id in self.briefs:
                return httpx.Response(200, json=self.briefs[patient_id])
            return httpx.Response(404, json={"detail": "No brief saved"})
        self.saved.append(json.loads(request.content))
        return httpx.Response(200, content=request.content)

    def _patient(self, patient_id: str, name: str) -> dict:
        return {
            "patient_id": patient_id,
            "display_name": name,
            "gender": "female",
            "treatment_approaches": [],
            "focus_topics": [],
            "index_event": None,
        }


SECRET_TEXT = "תוכן סיכום סודי בדוי"


def recording(appointment_id: str, status: str, number: int = 1) -> dict:
    """An audio note of one appointment, as records-service returns it to the therapist."""
    return {
        "note_id": f"20261201T070000000000Z-{number:016x}",
        "patient_id": "P1",
        "type": "audio",
        "status": status,
        "text": SECRET_TEXT,
        "homework": None,
        "appointment_id": appointment_id,
        "created_at": "2026-12-01T07:00:00Z",
        "updated_at": "2026-12-01T07:00:00Z",
    }


def stored_note(
    kind: str, status: str, created_at: str, text: str | None = None, number: int = 1, **fields
) -> dict:
    """A note as records-service returns it to the therapist: kind is written, pdf or audio."""
    return {
        "note_id": f"{created_at[:4]}{number:04d}T070000000000Z-{number:016x}",
        "patient_id": "P1",
        "type": kind,
        "status": status,
        "text": text,
        "homework": None,
        "s3_key": f"{kind}/P1/secret-key.bin" if kind != "written" else None,
        "published": False,
        "created_at": created_at,
        "updated_at": created_at,
        "from_brief": False,
        **fields,
    }


def at(utc: str):
    """A clock that always reads `utc`."""
    return lambda: datetime.fromisoformat(utc).astimezone(UTC)


# What the assistant model answers with.


def model_response(content: list, stop_reason: str) -> dict:
    return {
        "output": {"message": {"role": "assistant", "content": content}},
        "stopReason": stop_reason,
        "usage": {"inputTokens": 10, "outputTokens": 5, "totalTokens": 15},
    }


def says(text: str, stop_reason: str = "end_turn") -> dict:
    return model_response([{"text": text}], stop_reason)


def calls(*tool_uses: tuple[str, dict]) -> dict:
    content = [
        {"toolUse": {"toolUseId": f"u{number}", "name": name, "input": arguments}}
        for number, (name, arguments) in enumerate(tool_uses)
    ]
    return model_response(content, "tool_use")


TODAY = ("todays_appointments", {})


def brief_of(patient: str) -> tuple[str, dict]:
    return ("get_patient_brief", {"patient": patient})


def handbook(query: str = SLEEP) -> tuple[str, dict]:
    return ("search_handbook", {"query": query})
