"""The assistant's tools. Nothing here logs.

No tool takes a therapist id: the token the caller sent goes to the services as it is, and they
decide whose data it reaches, and a patient is found only in the caller's own list. The only
write is the brief the brief graph saves. Every other tool reads: no tool writes, proposes or saves
a summary. Counts are computed here and given as numbers: the graph's number check accepts only
numbers a tool result holds.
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
from records_client import (
    PatientName,
    RecordedNote,
    RecordsClient,
    RecordsError,
    SourceNote,
)
from schemas import MAX_MISSING_SUMMARIES, MAX_NAMED_PATIENTS, Brief

# The two refusals the assistant prompt names.
NOT_FOUND = "לא נמצא"
NO_ACCESS = "אין הרשאה"

# meetings_missing_summary: fixed texts, shown as the reply in place of the model's words. Togepy
# writes only the pre-session brief; a meeting's summary is the therapist's, or a recording's.
WRITE_SUMMARY_REDIRECT = (
    "אני יכול לכתוב רק תקציר לפני פגישה, על סמך הסיכומים הקיימים. "
    "סיכום פגישה נכתב על ידך (או נוצר מהקלטה). כדי ליצור סיכום, היכנס/י לדף המטופל/ת:"
)
ALL_MEETINGS_HAVE_SUMMARY = "לכל הפגישות של {name} כבר יש סיכום."
NO_STARTED_MEETINGS = "ל{name} עדיין אין פגישה שהתקיימה, ולכן אין פגישה לכתוב לה סיכום."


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
class MissingSummary:
    """A past meeting without a summary, for a button under the reply. Built from the tool result, never by the model."""

    patient_name: str = field(repr=False)
    when: str  # day_label and HH:MM in APP_TIME_ZONE, as the list shows it
    patient_id: str  # for the link to the new-summary page: never shown to the model
    slot_id: str  # the meeting's UTC slot id, the one summary_status matches


@dataclass(frozen=True)
class WeekAppointments:
    range_from: str  # the range asked for, or the working week: always named
    range_to: str
    period: str  # the range in words, as day_label: "יום ראשון, 13.12 עד יום חמישי, 17.12"
    booked_count: int  # every booked slot in the range, whatever the list shows
    with_summary: int  # ready or approved; processing is not counted here
    approved_count: int
    processing_count: int
    without_summary: int  # meetings that already started and are not ready or approved: what the buttons stand for
    appointments: list[WeekAppointment]  # at most ASSISTANT_WEEK_MAX_ITEMS
    truncated: bool
    # Code only, never shown to the model: the meetings that already started and are counted in
    # without_summary (not ready and not approved), at most MAX_MISSING_SUMMARIES, oldest first.
    missing_summaries: list[MissingSummary] = field(default_factory=list)


def summary_status(recordings: list[RecordedNote], slot_id: str) -> str:
    """The state of one appointment's summary. A failed or withdrawn recording does not count
    as a summary, unless it is the only one: a failed one is then shown as failed.
    A written note linked to the meeting (not saved from a brief) closes it when no recording is live."""
    own = [r for r in recordings if r.type == "audio" and r.appointment_id == slot_id]
    live = [r for r in own if r.status not in ("failed", "withdrawn")]
    if live:
        return SUMMARY_OF_STATUS[live[0].status]
    if any(
        r.type != "audio" and r.appointment_id == slot_id and not r.from_brief for r in recordings
    ):
        return "approved"
    return "failed" if any(r.status == "failed" for r in own) else "none"


@dataclass(frozen=True)
class MeetingsMissingSummary:
    """One patient's started meetings without a summary, newest first, and the fixed text to show."""

    patient_name: str = field(repr=False)
    message: str = field(repr=False)  # one of the fixed texts above
    missing_count: int  # every such meeting, whatever the list shows
    # Code only, never shown to the model: at most MAX_MISSING_SUMMARIES, for the links.
    meetings: list[MissingSummary] = field(default_factory=list)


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


@dataclass(frozen=True)
class PatientEntry:
    display_name: str = field(repr=False)
    gender: str | None


@dataclass(frozen=True)
class PatientList:
    patient_count: int
    patients: list[PatientEntry]


@dataclass(frozen=True)
class Count:
    type: str
    status: str
    count: int


@dataclass(frozen=True)
class PatientOverview:
    patient_name: str = field(repr=False)
    notes_total: int  # written notes, summaries saved from a brief and PDFs; not recordings
    notes_by_type_and_status: list[Count]
    recordings_total: int
    recordings_by_status: list[Count]  # a deleted or withdrawn recording is "deleted"
    appointments_booked: int
    appointments_cancelled_by_therapist: int
    appointments_past: int  # booked, and started before now
    appointments_upcoming: int
    first_appointment_date: str | None  # dd.MM.yyyy in APP_TIME_ZONE, booked ones
    last_appointment_date: str | None
    first_note_date: str | None  # the first and last source of any type
    last_note_date: str | None
    has_brief: bool
    brief_date: str | None


@dataclass(frozen=True)
class SourceEntry:
    type: str  # note, recording, summary or pdf
    status: str  # "deleted" for a deleted or withdrawn recording, and nothing else is given of it
    date: str  # dd.MM.yyyy in APP_TIME_ZONE
    approved: bool
    published: bool
    description: str | None = field(repr=False)


@dataclass(frozen=True)
class PatientSources:
    patient_name: str = field(repr=False)
    source_count: int  # all of them, whatever the list shows
    sources: list[SourceEntry]
    truncated: bool


@dataclass(frozen=True)
class ClinicFileEntry:
    name: str
    title: str
    version: str
    size_text: str  # for example "2 KB": the model quotes it and never converts
    uploaded_text: str  # dd.MM.yyyy in the app time zone
    uploaded_by: str


@dataclass(frozen=True)
class ClinicFiles:
    file_count: int
    files: list[ClinicFileEntry]


def source_type(note: SourceNote) -> str:
    """note, recording, summary (a note saved from a brief) or pdf."""
    if note.type == "audio":
        return "recording"
    if note.type == "pdf":
        return "pdf"
    return "summary" if note.from_brief else "note"


def is_deleted(note: SourceNote) -> bool:
    """A recording that was withdrawn, or whose files were deleted: its content is never given."""
    return note.type == "audio" and (note.status == "withdrawn" or note.files_deleted_at is not None)


def date_text(day: date) -> str:
    """A day as the therapist reads it in a reply: 13.12.2026. The tools give dates only in this form."""
    return f"{day:%d.%m.%Y}"


def size_text(size: int) -> str:
    """A file size in bytes as B, KB or MB (1024 steps), at most one decimal: "512 B", "2 KB", "1.5 MB"."""
    if size < 1024:
        return f"{size} B"
    unit, step = ("KB", 1024) if size < 1024**2 else ("MB", 1024**2)
    return f"{size / step:.1f}".removesuffix(".0") + f" {unit}"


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
        self._max_sources = settings.assistant_sources_max_items
        self._description_chars = settings.assistant_source_description_chars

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
        missing: list[MissingSummary] = []
        started_without = 0  # the true total behind the buttons, which are capped
        now = self._clock()
        for s in booked:
            local = s.start_time.astimezone(self._time_zone)
            status = (
                summary_status(recordings.get(s.patient_id, []), _utc_text(s.start_time))
                if s.patient_id
                else "none"
            )
            row = WeekAppointment(
                day_label(local.date()),
                local.strftime("%H:%M"),
                names.get(s.patient_id),
                status,
            )
            rows.append(row)
            # The same test as without_summary below: not ready and not approved.
            if status not in ("ready", "approved") and row.patient_name and s.start_time <= now:
                started_without += 1
                if len(missing) < MAX_MISSING_SUMMARIES:
                    missing.append(
                        MissingSummary(
                            row.patient_name, f"{row.day}, {row.time}", s.patient_id, _utc_text(s.start_time)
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
            without_summary=started_without,
            appointments=rows[: self._max_items],
            truncated=len(rows) > self._max_items,
            missing_summaries=missing,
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

    def _local_day(self, stamp: str) -> date:
        """The date of a UTC timestamp string in APP_TIME_ZONE."""
        moment = datetime.fromisoformat(stamp.replace("Z", "+00:00"))
        if moment.tzinfo is None:
            moment = moment.replace(tzinfo=UTC)
        return moment.astimezone(self._time_zone).date()

    def _local_date(self, stamp: str) -> str:
        """The same date, as dd.MM.yyyy text."""
        return date_text(self._local_day(stamp))

    def _resolve(self, token: str, patient: str) -> PatientName | Candidates | Refusal:
        """One of the caller's own patients, the candidates when several match, or "not found"."""
        matches = _match(patient, self._records.list_patients(token))
        if not matches:
            return Refusal(NOT_FOUND)
        return matches[0] if len(matches) == 1 else Candidates(matches)

    def find_patient(self, token: str, patient: str) -> PatientName | Candidates | Refusal:
        """One of the caller's own patients by name, from records-service with the caller's token."""
        return self._resolve(token, patient)

    def list_patients(self, token: str) -> PatientList:
        patients = self._records.list_patients(token)
        return PatientList(
            len(patients), [PatientEntry(p.display_name, p.gender) for p in patients]
        )

    def patient_overview(self, token: str, patient: str) -> PatientOverview | Candidates | Refusal:
        found = self._resolve(token, patient)
        if not isinstance(found, PatientName):
            return found
        try:
            notes = self._records.list_source_notes(token, found.patient_id)
            brief = self._records.get_saved_brief(token, found.patient_id)
        except RecordsError as exc:
            if exc.status == 403:
                return Refusal(NO_ACCESS)
            raise
        appointments = self._appointments.list_patient_appointments(token, found.patient_id)
        now = self._clock()
        booked = sorted(a.start_time for a in appointments if a.status == "booked")
        local_days = [date_text(t.astimezone(self._time_zone).date()) for t in booked]
        written = Counter(
            (source_type(n), n.status) for n in notes if n.type != "audio"
        )
        recordings = Counter("deleted" if is_deleted(n) else n.status for n in notes if n.type == "audio")
        dates = [date_text(day) for day in sorted(self._local_day(n.created_at) for n in notes)]
        return PatientOverview(
            patient_name=found.display_name,
            notes_total=sum(written.values()),
            notes_by_type_and_status=[Count(t, st, c) for (t, st), c in sorted(written.items())],
            recordings_total=sum(recordings.values()),
            recordings_by_status=[Count("recording", st, c) for st, c in sorted(recordings.items())],
            appointments_booked=len(booked),
            appointments_cancelled_by_therapist=sum(a.status == "cancelled" for a in appointments),
            appointments_past=sum(t <= now for t in booked),
            appointments_upcoming=sum(t > now for t in booked),
            first_appointment_date=local_days[0] if local_days else None,
            last_appointment_date=local_days[-1] if local_days else None,
            first_note_date=dates[0] if dates else None,
            last_note_date=dates[-1] if dates else None,
            has_brief=brief is not None,
            brief_date=self._local_date(brief.generated_at) if brief else None,
        )

    def list_patient_sources(self, token: str, patient: str) -> PatientSources | Candidates | Refusal:
        found = self._resolve(token, patient)
        if not isinstance(found, PatientName):
            return found
        try:
            notes = self._records.list_source_notes(token, found.patient_id)
        except RecordsError as exc:
            if exc.status == 403:
                return Refusal(NO_ACCESS)
            raise
        entries = []
        for n in sorted(notes, key=lambda n: n.created_at):
            kind = source_type(n)
            if is_deleted(n):
                # Only that it was deleted: not its status, text or publication.
                entries.append(SourceEntry(kind, "deleted", self._local_date(n.created_at), False, False, None))
                continue
            text = " ".join((n.text or "").split())[: self._description_chars]
            entries.append(
                SourceEntry(
                    kind, n.status, self._local_date(n.created_at), n.status == "approved", n.published, text or None
                )
            )
        return PatientSources(
            found.display_name, len(entries), entries[: self._max_sources], len(entries) > self._max_sources
        )

    def meetings_missing_summary(
        self, token: str, patient: str
    ) -> MeetingsMissingSummary | Candidates | Refusal:
        """Read only. The patient's booked meetings that already started and have no ready or
        approved summary (the test of week_appointments), newest first. It writes nothing: the
        therapist writes the summary on the new-summary page that each item links to."""
        found = self.find_patient(token, patient)
        if not isinstance(found, PatientName):
            return found
        try:
            notes = self._records.list_recordings(token, found.patient_id)
        except RecordsError as exc:
            if exc.status == 403:
                return Refusal(NO_ACCESS)
            raise
        appointments = self._appointments.list_patient_appointments(token, found.patient_id)
        now = self._clock()
        started = sorted(
            (a.start_time for a in appointments if a.status == "booked" and a.start_time <= now), reverse=True
        )
        missing = []
        for start in started:
            slot_id = _utc_text(start)
            if summary_status(notes, slot_id) in ("ready", "approved"):
                continue
            local = start.astimezone(self._time_zone)
            when = f"{day_label(local.date())}, {local:%H:%M}"
            missing.append(MissingSummary(found.display_name, when, found.patient_id, slot_id))
        if missing:
            message = WRITE_SUMMARY_REDIRECT
        elif started:
            message = ALL_MEETINGS_HAVE_SUMMARY.format(name=found.display_name)
        else:
            message = NO_STARTED_MEETINGS.format(name=found.display_name)
        return MeetingsMissingSummary(found.display_name, message, len(missing), missing[:MAX_MISSING_SUMMARIES])

    def list_clinic_files(self, token: str) -> ClinicFiles:
        files = self._records.list_clinic_files(token)
        return ClinicFiles(
            len(files),
            [
                ClinicFileEntry(
                    f.name, f.title, f.version, size_text(f.size), self._local_date(f.uploaded_at), f.uploaded_by
                )
                for f in files
            ],
        )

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
