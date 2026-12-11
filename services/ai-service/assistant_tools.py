"""The assistant's tools. Nothing here logs.

No tool takes a therapist id: the token the caller sent goes to the services as it is, and they
decide whose data it reaches. The only write is the brief the brief graph saves.
"""

import re
from collections import Counter
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import UTC, date, datetime, time, timedelta
from zoneinfo import ZoneInfo

from appointments_client import AppointmentsClient
from assistant_model import day_label, working_week
from brief_graph import BriefGraph, BriefReport
from config import Settings
from handbook_loader import HandbookChunk
from rag_index import HandbookIndex
from records_client import PatientName, RecordedNote, RecordsClient, RecordsError
from schemas import MAX_NAMED_PATIENTS, Brief

# The two refusals the assistant prompt names.
NOT_FOUND = "לא נמצא"
NO_ACCESS = "אין הרשאה"


def invalid_range(max_days: int) -> str:
    """A range that is not YYYY-MM-DD dates, reversed, or longer than ASSISTANT_WEEK_MAX_DAYS."""
    return (
        f"טווח התאריכים לא תקין: התאריכים בפורמט YYYY-MM-DD, מהתחלה לסוף, ועד {max_days} ימים. "
        "בלי תאריכים: שבוע העבודה."
    )
# A note's status as the therapist sees a summary. failed and withdrawn are handled apart.
SUMMARY_OF_STATUS = {
    "uploaded": "processing",
    "transcribing": "processing",
    "summarizing": "processing",
    "draft": "ready",
    "approved": "approved",
}
DATE = re.compile(r"\d{4}-\d{2}-\d{2}")
# Up to two Hebrew prefix letters written as part of the next word, as in "ולדנה".
NAME_PREFIX = "[והלבמשכ]{0,2}"


@dataclass(frozen=True)
class Appointment:
    time: str  # HH:MM in APP_TIME_ZONE
    patient_name: str | None = field(repr=False)


@dataclass(frozen=True)
class TodaysAppointments:
    day: str  # day_label of today, in APP_TIME_ZONE
    count: int
    appointments: list[Appointment]


@dataclass(frozen=True)
class NextAppointment:
    day: str  # day_label in APP_TIME_ZONE
    date: str  # YYYY-MM-DD in APP_TIME_ZONE
    time: str  # HH:MM in APP_TIME_ZONE
    patient_name: str | None = field(repr=False)


@dataclass(frozen=True)
class NoUpcomingAppointment:
    message: str


@dataclass(frozen=True)
class WeekAppointment:
    day: str  # day_label in APP_TIME_ZONE
    time: str  # HH:MM in APP_TIME_ZONE
    patient_name: str | None = field(repr=False)
    summary_status: str  # none, processing, ready, approved or failed


@dataclass(frozen=True)
class WeekAppointments:
    range_from: str  # the range asked for, or the working week: always named
    range_to: str
    period: str  # the range in words, as day_label: "יום ראשון, 13.12 עד יום חמישי, 17.12"
    booked_count: int  # every booked slot in the range, whatever the list shows
    with_summary: int  # ready or approved; processing is not counted here
    approved_count: int
    processing_count: int
    without_summary: int
    appointments: list[WeekAppointment]  # at most ASSISTANT_WEEK_MAX_ITEMS
    truncated: bool


def summary_status(recordings: list[RecordedNote], slot_id: str) -> str:
    """The state of one appointment's summary. A failed or withdrawn recording does not count
    as a summary, unless it is the only one: a failed one is then shown as failed."""
    own = [r for r in recordings if r.type == "audio" and r.appointment_id == slot_id]
    live = [r for r in own if r.status not in ("failed", "withdrawn")]
    if live:
        return SUMMARY_OF_STATUS[live[0].status]
    return "failed" if any(r.status == "failed" for r in own) else "none"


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
        self._max_days = settings.assistant_week_max_days
        self._max_items = settings.assistant_week_max_items
        self._next_days = settings.assistant_next_appointment_days
        self._invalid_range = invalid_range(self._max_days)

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
        return TodaysAppointments(day_label(today), len(appointments), appointments)

    def next_appointment(self, token: str) -> NextAppointment | NoUpcomingAppointment:
        """The earliest booked slot that starts after now, up to ASSISTANT_NEXT_APPOINTMENT_DAYS ahead."""
        now = self._clock()
        slots = self._appointments.list_slots(
            token, _utc_text(now), _utc_text(now + timedelta(days=self._next_days))
        )
        # The range includes its start, and a slot that starts right now is not the next one.
        upcoming = [s for s in slots if s.status == "booked" and s.start_time > now]
        if not upcoming:
            return NoUpcomingAppointment(f"אין פגישה קרובה ב-{self._next_days} הימים הבאים.")
        first = min(upcoming, key=lambda s: s.start_time)
        names = {p.patient_id: p.display_name for p in self._records.list_patients(token)}
        local = first.start_time.astimezone(self._time_zone)
        return NextAppointment(
            day_label(local.date()),
            local.date().isoformat(),
            local.strftime("%H:%M"),
            names.get(first.patient_id),
        )

    def week_appointments(self, token: str, first: str, last: str) -> WeekAppointments | Refusal:
        """Booked slots from `first` to `last` (YYYY-MM-DD, both included). Both empty: the working week."""
        days = self._range(first, last)
        if days is None:
            return Refusal(self._invalid_range)
        start_day, end_day = days
        start = datetime.combine(start_day, time(), self._time_zone)
        end = datetime.combine(end_day + timedelta(days=1), time(), self._time_zone)
        slots = self._appointments.list_slots(
            token, _utc_text(start), _utc_text(end - timedelta(seconds=1))
        )
        booked = sorted((s for s in slots if s.status == "booked"), key=lambda s: s.start_time)
        names: dict[str, str] = {}
        recordings: dict[str, list[RecordedNote]] = {}
        if booked:
            names = {p.patient_id: p.display_name for p in self._records.list_patients(token)}
            for patient_id in {s.patient_id for s in booked if s.patient_id}:
                try:
                    recordings[patient_id] = self._records.list_recordings(token, patient_id)
                except RecordsError as exc:
                    if exc.status == 403:
                        return Refusal(NO_ACCESS)
                    raise
        rows = []
        for s in booked:
            local = s.start_time.astimezone(self._time_zone)
            status = (
                summary_status(recordings.get(s.patient_id, []), _utc_text(s.start_time))
                if s.patient_id
                else "none"
            )
            rows.append(
                WeekAppointment(
                    day_label(local.date()),
                    local.strftime("%H:%M"),
                    names.get(s.patient_id),
                    status,
                )
            )
        counts = Counter(row.summary_status for row in rows)
        with_summary = counts["ready"] + counts["approved"]
        period = day_label(start_day)
        if end_day != start_day:
            period = f"{period} עד {day_label(end_day)}"
        return WeekAppointments(
            range_from=start_day.isoformat(),
            range_to=end_day.isoformat(),
            period=period,
            booked_count=len(rows),
            with_summary=with_summary,
            approved_count=counts["approved"],
            processing_count=counts["processing"],
            without_summary=len(rows) - with_summary,
            appointments=rows[: self._max_items],
            truncated=len(rows) > self._max_items,
        )

    def _range(self, first: str, last: str) -> tuple[date, date] | None:
        """The days asked for, or None when the range is not valid. Both empty: the working week."""
        if not first and not last:
            return working_week(self._clock().astimezone(self._time_zone).date())
        if not (DATE.fullmatch(first) and DATE.fullmatch(last)):
            return None
        try:
            start, end = date.fromisoformat(first), date.fromisoformat(last)
        except ValueError:
            return None
        if not 1 <= (end - start).days + 1 <= self._max_days:
            return None
        return start, end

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

    def patients_named(self, token: str, *texts: str) -> list[PatientName]:
        """The caller's patients whose full name is in `texts`, as whole words, the first one
        possibly after NAME_PREFIX: at most MAX_NAMED_PATIENTS, in order of appearance. Not a
        tool of the model. If the list cannot be fetched there are none: the reply does not
        depend on it."""
        try:
            patients = self._records.list_patients(token)
        except RecordsError:
            return []
        # One space between words, in the texts and the names, and a line between the texts.
        text = "\n".join(" ".join(t.split()) for t in texts)
        found = []
        for patient in patients:
            name = " ".join(patient.display_name.split())
            match = name and re.search(rf"(?<!\w){NAME_PREFIX}{re.escape(name)}(?!\w)", text)
            if match:
                found.append((match.start(), patient))
        found.sort(key=lambda item: item[0])
        return [patient for _, patient in found[:MAX_NAMED_PATIENTS]]

    def handbook_versions(self) -> frozenset[str]:
        """The versions of the handbook documents: numbers a reply may give (see the graph's check)."""
        return self._handbook_index.versions()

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
