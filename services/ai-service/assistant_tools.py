"""The assistant's three tools. Nothing here logs.

No tool takes a therapist id: the token the caller sent goes to the services as it is, and they
decide whose data it reaches. The only write is the brief the brief graph saves.
"""

from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import UTC, datetime, time, timedelta
from zoneinfo import ZoneInfo

from appointments_client import AppointmentsClient
from brief_graph import BriefGraph, BriefReport
from config import Settings
from handbook_loader import HandbookChunk
from rag_index import HandbookIndex
from records_client import PatientName, RecordsClient, RecordsError
from schemas import Brief

# The two refusals the assistant prompt names.
NOT_FOUND = "לא נמצא"
NO_ACCESS = "אין הרשאה"


@dataclass(frozen=True)
class Appointment:
    time: str  # HH:MM in APP_TIME_ZONE
    patient_name: str | None = field(repr=False)


@dataclass(frozen=True)
class TodaysAppointments:
    count: int
    appointments: list[Appointment]


@dataclass(frozen=True)
class PatientBrief:
    patient_id: str
    patient_name: str = field(repr=False)
    brief: Brief = field(repr=False)


@dataclass(frozen=True)
class Candidates:
    """Several patients match, and nothing was generated."""

    patients: list[PatientName]


@dataclass(frozen=True)
class Refusal:
    message: str


def _utc_text(moment: datetime) -> str:
    """The format of a slot id, which appointments-service compares as text."""
    return moment.astimezone(UTC).strftime("%Y-%m-%dT%H:%M:%SZ")


def _match(patient: str, patients: list[PatientName]) -> list[PatientName]:
    """By id, else by the full name, else by whole words of the name."""
    by_id = [p for p in patients if p.patient_id == patient.strip()]
    if by_id:
        return by_id
    words = patient.casefold().split()
    if not words:
        return []
    names = [(p, p.display_name.casefold().split()) for p in patients]
    full = [p for p, name in names if name == words]
    return full or [p for p, name in names if set(words) <= set(name)]


class AssistantTools:
    def __init__(
        self,
        settings: Settings,
        records: RecordsClient,
        appointments: AppointmentsClient,
        handbook_index: HandbookIndex,
        brief_graph: BriefGraph,
        clock: Callable[[], datetime] = lambda: datetime.now(UTC),
    ):
        self._time_zone = ZoneInfo(settings.app_time_zone)
        self._records = records
        self._appointments = appointments
        self._handbook_index = handbook_index
        self._brief_graph = brief_graph
        self._clock = clock

    def todays_appointments(self, token: str) -> TodaysAppointments:
        today = self._clock().astimezone(self._time_zone).date()
        # Midnight to midnight, so a day the clocks change keeps its 23 or 25 hours.
        start, end = (
            datetime.combine(day, time(), self._time_zone)
            for day in (today, today + timedelta(days=1))
        )
        slots = self._appointments.list_slots(
            token, _utc_text(start), _utc_text(end - timedelta(seconds=1))
        )
        booked = sorted((s for s in slots if s.status == "booked"), key=lambda s: s.start_time)
        names = {}
        if booked:
            names = {p.patient_id: p.display_name for p in self._records.list_patients(token)}
        appointments = [
            Appointment(
                s.start_time.astimezone(self._time_zone).strftime("%H:%M"), names.get(s.patient_id)
            )
            for s in booked
        ]
        return TodaysAppointments(len(appointments), appointments)

    def get_patient_brief(
        self, token: str, patient: str, report: BriefReport | None = None
    ) -> PatientBrief | Candidates | Refusal:
        matches = _match(patient, self._records.list_patients(token))
        if not matches:
            return Refusal(NOT_FOUND)
        if len(matches) > 1:
            return Candidates(matches)
        patient_id = matches[0].patient_id
        try:
            # The graph's first call is GET /patients/{id}: records-service checks ownership
            # before a note is read or anything is generated.
            brief = self._brief_graph.run(token, patient_id, report)
        except RecordsError as exc:
            if exc.status == 403:
                return Refusal(NO_ACCESS)
            raise
        return PatientBrief(patient_id, matches[0].display_name, brief)

    def search_handbook(
        self, query: str, retrieved: list[tuple[str, float]] | None = None
    ) -> list[HandbookChunk]:
        """The chunks above the threshold, best first. Their ids and scores go to `retrieved`."""
        if not query.strip():
            return []
        hits = self._handbook_index.search([query])
        if retrieved is not None:
            retrieved.extend((hit.chunk.chunk_id, hit.score) for hit in hits)
        return [hit.chunk for hit in hits]
