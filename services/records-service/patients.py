"""Patient profile and recording consent."""

import uuid
from typing import Annotated

from fastapi import Depends, FastAPI, Request
from pydantic import BaseModel, ConfigDict, Field, StrictBool

from access import THERAPIST_ONLY, require_patient
from auth import Principal, require_role
from recordings import withdraw_recordings

ShortText = Annotated[str, Field(min_length=1, max_length=200)]
Topics = Annotated[list[ShortText], Field(max_length=50)]


class PatientIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    display_name: ShortText  # a fake name: synthetic data only
    treatment_approaches: Topics = []
    focus_topics: Topics = []
    index_event: str | None = Field(None, max_length=2000)


class ConsentIn(BaseModel):
    # No side field: the side written is the caller's role.
    model_config = ConfigDict(extra="forbid")

    consent: StrictBool


class ConsentSide(BaseModel):
    granted: bool = False
    updated_at: str | None = None


class Consent(BaseModel):
    patient: ConsentSide = ConsentSide()
    therapist: ConsentSide = ConsentSide()


class Patient(BaseModel):
    patient_id: str
    display_name: str
    treatment_approaches: list[str]
    focus_topics: list[str]
    index_event: str | None
    consent: Consent


def register(app: FastAPI) -> None:
    @app.post("/patients", status_code=201)
    def create_patient(
        body: PatientIn,
        request: Request,
        principal: Principal = Depends(require_role("therapist")),
    ) -> Patient:
        patient = Patient(patient_id=str(uuid.uuid4()), consent=Consent(), **body.model_dump())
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

    @app.get("/patients/{patient_id}/consent")
    def read_consent(patient: dict = Depends(require_patient)) -> Consent:
        return patient["consent"]

    @app.put("/patients/{patient_id}/consent")
    def set_consent(
        body: ConsentIn,
        request: Request,
        patient: dict = Depends(require_patient),
        principal: Principal = Depends(require_role("therapist", "patient")),
    ) -> Consent:
        db = request.app.state.db
        # The flag first: from here on no upload or step that needs consent can pass.
        consent = db.set_consent(
            patient["therapist_id"], patient["patient_id"], principal.role, body.consent
        )
        if not body.consent:
            withdraw_recordings(db, patient["patient_id"])
        return consent
