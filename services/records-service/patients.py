"""Patient profile and recording consent, one consent per appointment."""

import uuid
from typing import Annotated, Literal

from fastapi import Depends, FastAPI, Request
from pydantic import AfterValidator, BaseModel, ConfigDict, Field, StrictBool

from access import THERAPIST_ONLY, require_patient
from auth import Principal, require_role
from notes import check_slot_id
from recordings import withdraw_recordings

ShortText = Annotated[str, Field(min_length=1, max_length=200)]
Topics = Annotated[list[ShortText], Field(max_length=50)]
SlotId = Annotated[str, AfterValidator(check_slot_id)]


class PatientIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    display_name: ShortText  # a fake name: synthetic data only
    gender: Literal["female", "male"]  # required on create
    treatment_approaches: Topics = []
    focus_topics: Topics = []
    index_event: str | None = Field(None, max_length=2000)


class ConsentIn(BaseModel):
    # No side field: the side written is the caller's role.
    model_config = ConfigDict(extra="forbid")

    consent: StrictBool


class AppointmentConsent(BaseModel):
    patient: bool = False
    therapist: bool = False
    locked: bool = False  # set when the upload is confirmed: no withdrawal after that


class Patient(BaseModel):
    patient_id: str
    display_name: str
    gender: Literal["female", "male"] | None = None  # None only for a patient stored before this field
    treatment_approaches: list[str]
    focus_topics: list[str]
    index_event: str | None


def register(app: FastAPI) -> None:
    @app.post("/patients", status_code=201)
    def create_patient(
        body: PatientIn,
        request: Request,
        principal: Principal = Depends(require_role("therapist")),
    ) -> Patient:
        patient = Patient(patient_id=str(uuid.uuid4()), **body.model_dump())
        request.app.state.db.put_patient(
            {"therapist_id": principal.therapist_id, **patient.model_dump()}
        )
        return patient

    @app.get("/patients")
    def list_patients(
        request: Request, principal: Principal = Depends(require_role("therapist"))
    ) -> list[Patient]:
        return request.app.state.db.list_patients(principal.therapist_id)

    @app.get("/patients/{patient_id}", dependencies=THERAPIST_ONLY)
    def read_patient(patient: dict = Depends(require_patient)) -> Patient:
        return patient

    @app.get("/patients/{patient_id}/consents")
    def read_consents(patient: dict = Depends(require_patient)) -> dict[str, AppointmentConsent]:
        """Keyed by slot id. An appointment that is not here has no consent from either side."""
        return patient.get("consents", {})

    @app.put("/patients/{patient_id}/consents/{slot_id}")
    def set_consent(
        slot_id: SlotId,
        body: ConsentIn,
        request: Request,
        patient: dict = Depends(require_patient),
        principal: Principal = Depends(require_role("therapist", "patient")),
    ) -> AppointmentConsent:
        db = request.app.state.db
        # The flag first: from here on no upload for this appointment can be issued or confirmed.
        consent = db.set_consent(
            patient["therapist_id"], patient["patient_id"], slot_id, principal.role, body.consent
        )
        if not body.consent:
            withdraw_recordings(db, patient["patient_id"], slot_id)
        return consent
