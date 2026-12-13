"""Published slots, booking and cancelling.

A slot's id is its UTC start time. therapist_id and patient_id come only from the token.
"""

import re
from datetime import UTC, datetime, timedelta
from typing import Annotated, Literal

from fastapi import Depends, FastAPI, HTTPException, Path, Query, Request
from pydantic import BaseModel, BeforeValidator, ConfigDict, StrictBool, field_validator

from auth import Principal, require_patient_access, require_role
from db import utc_now, utc_text

SLOT_ID = re.compile(r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z")
FIRST_TIME = "0000-01-01T00:00:00Z"
LAST_TIME = "9999-12-31T23:59:59Z"

SlotStatus = Literal["free", "booked", "cancelled"]


def parse_time(value: object) -> datetime:
    """An ISO 8601 text with an offset, as UTC."""
    if not isinstance(value, str):
        raise ValueError("must be an ISO 8601 date and time")
    moment = datetime.fromisoformat(value)
    if moment.utcoffset() is None:
        raise ValueError("an offset is required, for example Z or +02:00")
    # Keeps the conversion to UTC and the end time inside the years datetime can hold.
    if not 1 < moment.year < 9999:
        raise ValueError("year out of range")
    return moment.astimezone(UTC)


Time = Annotated[datetime, BeforeValidator(parse_time)]


class SlotIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    start_time: Time
    published: StrictBool = True

    @field_validator("start_time")
    @classmethod
    def check_start(cls, start: datetime) -> datetime:
        if start.second or start.microsecond:
            raise ValueError("seconds must be 0")
        if start <= datetime.now(UTC):
            raise ValueError("must be in the future")
        return start


class PublishIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    published: StrictBool


class PatientSlot(BaseModel):
    """What a patient sees of a slot: times only."""

    slot_id: str
    start_time: str
    end_time: str


class Appointment(PatientSlot):
    """A patient's own appointment."""

    status: SlotStatus


class TherapistAppointment(BaseModel):
    """One appointment with a patient, as their therapist sees it: when, and its status."""

    start_time: str
    status: SlotStatus


class Slot(Appointment):
    """What the therapist sees."""

    published: bool
    patient_id: str | None = None


def view(model: type[PatientSlot], item: dict) -> PatientSlot:
    return model(slot_id=item["start_time"], **item)


def not_found() -> HTTPException:
    # Missing, unpublished and another therapist's slot all get exactly this.
    return HTTPException(404, "Slot not found")


def checked_id(slot_id: str) -> str:
    if not SLOT_ID.fullmatch(slot_id):
        raise not_found()
    return slot_id


def own_slot(request: Request, therapist_id: str, slot_id: str) -> dict:
    """Explains a refused write: the slot as it is now, or 404."""
    item = request.app.state.db.get_slot(therapist_id, slot_id)
    if item is None:
        raise not_found()
    return item


def register(app: FastAPI) -> None:
    @app.post("/slots", status_code=201)
    def publish_slot(
        body: SlotIn,
        request: Request,
        principal: Principal = Depends(require_role("therapist")),
    ) -> Slot:
        db = request.app.state.db
        start = utc_text(body.start_time)
        end = utc_text(body.start_time + timedelta(minutes=request.app.state.settings.slot_minutes))
        # A read and then a write: two overlapping publishes at the same moment could both pass.
        for other in db.list_slots(principal.therapist_id, FIRST_TIME, end):
            if other["status"] != "cancelled" and other["start_time"] < end and other["end_time"] > start:
                raise HTTPException(409, "The slot overlaps another slot")
        now = utc_now()
        item = {
            "therapist_id": principal.therapist_id,
            "start_time": start,
            "end_time": end,
            "status": "free",
            "published": body.published,
            "created_at": now,
            "updated_at": now,
        }
        db.put_slot(item)
        return view(Slot, item)

    @app.get("/slots", response_model=None)
    def list_slots(
        request: Request,
        first: Annotated[Time | None, Query(alias="from")] = None,
        last: Annotated[Time | None, Query(alias="to")] = None,
        principal: Principal = Depends(require_role("therapist", "patient")),
    ) -> list[Slot] | list[PatientSlot]:
        low = utc_text(first) if first else FIRST_TIME
        high = utc_text(last) if last else LAST_TIME
        now = utc_now()
        if principal.role == "patient":
            low = max(low, now)
        if low > high:  # DynamoDB rejects such a range
            return []
        items = request.app.state.db.list_slots(principal.therapist_id, low, high)
        if principal.role == "therapist":
            return [view(Slot, item) for item in items]
        return [
            view(PatientSlot, item)
            for item in items
            if item["published"] and item["status"] == "free" and item["start_time"] > now
        ]

    @app.put("/slots/{slot_id}/publish")
    def set_published(
        slot_id: str,
        body: PublishIn,
        request: Request,
        principal: Principal = Depends(require_role("therapist")),
    ) -> Slot:
        slot_id = checked_id(slot_id)
        item = request.app.state.db.set_published(principal.therapist_id, slot_id, body.published)
        if item is None:
            own_slot(request, principal.therapist_id, slot_id)
            raise HTTPException(409, "Only a free slot that has not started can be changed")
        return view(Slot, item)

    @app.post("/slots/{slot_id}/cancel")
    def withdraw_slot(
        slot_id: str,
        request: Request,
        principal: Principal = Depends(require_role("therapist")),
    ) -> Slot:
        slot_id = checked_id(slot_id)
        item = request.app.state.db.withdraw(principal.therapist_id, slot_id)
        if item is None:
            own_slot(request, principal.therapist_id, slot_id)
            raise HTTPException(409, "The slot is already cancelled or has started")
        return view(Slot, item)

    @app.post("/slots/{slot_id}/booking", status_code=201)
    def book_slot(
        slot_id: str,
        request: Request,
        principal: Principal = Depends(require_role("patient")),
    ) -> Appointment:
        slot_id = checked_id(slot_id)
        item = request.app.state.db.book(principal.therapist_id, slot_id, principal.patient_id)
        if item is None:
            if not own_slot(request, principal.therapist_id, slot_id)["published"]:
                raise not_found()
            raise HTTPException(409, "The slot is not available")
        return view(Appointment, item)

    @app.delete("/slots/{slot_id}/booking")
    def cancel_booking(
        slot_id: str,
        request: Request,
        principal: Principal = Depends(require_role("patient")),
    ) -> PatientSlot:
        slot_id = checked_id(slot_id)
        item = request.app.state.db.unbook(principal.therapist_id, slot_id, principal.patient_id)
        if item is None:
            current = own_slot(request, principal.therapist_id, slot_id)
            if current.get("patient_id", principal.patient_id) != principal.patient_id:
                raise HTTPException(403, "Forbidden")
            if not current["published"]:
                raise not_found()
            raise HTTPException(409, "There is no booking that can be cancelled")
        return view(PatientSlot, item)

    @app.get(
        "/patients/{patient_id}/appointments", dependencies=[Depends(require_role("patient"))]
    )
    def list_appointments(
        request: Request, principal: Principal = Depends(require_patient_access)
    ) -> list[Appointment]:
        # require_patient_access has limited the path id to the token's own patient_id.
        items = request.app.state.db.list_patient_slots(principal.patient_id)
        return [
            view(Appointment, item)
            for item in items
            if item["therapist_id"] == principal.therapist_id
        ]

    @app.get("/therapist/patients/{patient_id}/appointments")
    def list_patient_appointments(
        request: Request,
        patient_id: Annotated[str, Path(pattern=r"^[0-9A-Za-z_-]{1,64}$")],
        principal: Principal = Depends(require_role("therapist")),
    ) -> list[TherapistAppointment]:
        # Read-only. The index is keyed by patient only, so the token's therapist filters it:
        # another therapist's appointments with the same id never show.
        items = request.app.state.db.list_patient_slots(patient_id)
        return [
            TherapistAppointment(start_time=item["start_time"], status=item["status"])
            for item in items
            if item["therapist_id"] == principal.therapist_id
        ]
