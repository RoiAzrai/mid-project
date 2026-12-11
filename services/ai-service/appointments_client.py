"""The calls to appointments-service, always with the caller's own token. Read-only."""

import httpx
from pydantic import AwareDatetime, BaseModel

from config import Settings
from service_client import ServiceClient, ServiceError


class Slot(BaseModel):
    """A slot as the therapist gets it. A patient's view has no status, so it does not parse."""

    start_time: AwareDatetime
    status: str
    patient_id: str | None = None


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
