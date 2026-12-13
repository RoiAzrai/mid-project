"""The calls to appointments-service, always with the caller's own token. Read-only."""

import httpx
from pydantic import AwareDatetime, BaseModel

from config import Settings
from records_client import PATIENT_ID
from service_client import ServiceClient, ServiceError


class Slot(BaseModel):
    """A slot as the therapist gets it. A patient's view has no status, so it does not parse."""

    start_time: AwareDatetime
    status: str
    patient_id: str | None = None


class PatientAppointment(BaseModel):
    """One appointment with one patient, as their therapist gets it."""

    start_time: AwareDatetime
    status: str


class AppointmentsError(ServiceError):
    service = "appointments-service"


class AppointmentsClient(ServiceClient):
    error = AppointmentsError

    def __init__(self, settings: Settings, transport: httpx.BaseTransport | None = None):
        super().__init__(settings, settings.appointments_url, transport)

    def list_slots(self, token: str, first: str, last: str) -> list[Slot]:
        """The therapist's slots that start between `first` and `last`, both included."""
        params = {"from": first, "to": last}
        return self._parse(list[Slot], self._request("GET", token, "/slots", params=params))

    def list_patient_appointments(self, token: str, patient_id: str) -> list[PatientAppointment]:
        """The caller's appointments with one patient: appointments-service filters by the token's therapist."""
        if not PATIENT_ID.fullmatch(patient_id):
            raise AppointmentsError(403)
        path = f"/therapist/patients/{patient_id}/appointments"
        return self._parse(list[PatientAppointment], self._request("GET", token, path))
