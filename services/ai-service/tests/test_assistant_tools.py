import inspect
import json
import logging
import traceback
from dataclasses import asdict

import httpx
import pytest
from assistant_fakes import (
    DANA_COHEN,
    DANA_LEVI,
    NOAM,
    OTHER_TOKEN,
    OWNER,
    SECRET_TEXT,
    TOKEN,
    YOAV,
    Services,
    at,
    recording,
    slot,
)
from brief_fakes import BRIEF_ENV, HANDBOOK, FakeModel
from rag_fakes import SLEEP, WORK, FakeEmbedder

from appointments_client import AppointmentsClient, AppointmentsError
from assistant_model import TOOL_CONFIG
from assistant_tools import (
    invalid_range,
    ALL_MEETINGS_HAVE_SUMMARY,
    NO_ACCESS,
    NO_STARTED_MEETINGS,
    NOT_FOUND,
    WRITE_SUMMARY_REDIRECT,
    AssistantTools,
    Candidates,
    NextAppointment,
    NoUpcomingAppointment,
    PatientBrief,
    Refusal,
    WeekAppointments,
)
from brief_graph import BriefGraph
from brief_writer import BriefWriter
from config import get_settings
from rag_index import HandbookIndex, PatientRecordsIndex
from records_client import RecordsClient, RecordsError

TOOLS = (
    "todays_appointments",
    "next_appointment",
    "get_patient_brief",
    "search_handbook",
    "week_appointments",
    "list_patients",
    "patient_overview",
    "list_patient_sources",
    "list_clinic_files",
    "meetings_missing_summary",
)
NOW = "2026-12-08T09:00:00Z"  # a Tuesday; the working week is 6 to 10 December
NAMES = (DANA_LEVI, DANA_COHEN, YOAV, NOAM)


@pytest.fixture(autouse=True)
def assistant_env(monkeypatch):
    for key, value in BRIEF_ENV.items():
        monkeypatch.setenv(key, value)
    monkeypatch.setenv("RECORDS_URL", "http://records.test")
    monkeypatch.setenv("APPOINTMENTS_URL", "http://appointments.test")


class Setup:
    """The tools with the real clients, indexes and brief graph around the fakes."""

    def __init__(self, directory, services: Services | None = None, *, now: str = NOW):
        (directory / "sample.md").write_text(HANDBOOK.replace("לפני הפגישה", SLEEP), "utf-8")
        settings = get_settings()
        self.services = services or Services()
        self.model = FakeModel()
        self.embedder = FakeEmbedder()
        records = RecordsClient(settings, self.services.transport)
        handbook = HandbookIndex(settings, self.embedder, directory)
        graph = BriefGraph(
            settings,
            records,
            PatientRecordsIndex(settings, self.embedder),
            handbook,
            BriefWriter(settings, self.model),
        )
        self.tools = AssistantTools(
            settings,
            records,
            AppointmentsClient(settings, self.services.transport),
            handbook,
            graph,
            clock=at(now),
        )


# todays_appointments


def test_todays_appointments_gives_local_time_name_and_count(tmp_path):
    services = Services(
        slots=[
            slot("2026-12-08T12:00:00Z", "P3"),
            slot("2026-12-08T07:00:00Z", "P1"),
            slot("2026-12-08T08:00:00Z"),  # free
            slot("2026-12-08T10:00:00Z", "P2", status="cancelled"),
        ]
    )
    result = Setup(tmp_path, services).tools.todays_appointments(TOKEN)
    assert result.count == 2
    assert [(a.time, a.patient_name) for a in result.appointments] == [
        ("09:00", DANA_LEVI),
        ("14:00", YOAV),
    ]


@pytest.mark.parametrize("slots", [[], [slot("2026-12-08T08:00:00Z")]], ids=["none", "only free"])
def test_todays_appointments_with_nothing_booked(tmp_path, slots):
    setup = Setup(tmp_path, Services(slots=slots))
    result = setup.tools.todays_appointments(TOKEN)
    assert (result.count, result.appointments) == (0, [])
    assert setup.services.calls() == ["GET /slots"]  # no names are needed


def test_a_booked_patient_that_records_does_not_list_has_no_name(tmp_path):
    setup = Setup(tmp_path, Services(slots=[slot("2026-12-08T07:00:00Z", "P404")]))
    result = setup.tools.todays_appointments(TOKEN)
    assert result.count == 1
    assert result.appointments[0].patient_name is None


@pytest.mark.parametrize(
    "zone,now,first,last,times",
    [
        # 00:30 on 9 December in Israel, still 8 December in UTC.
        (
            "Asia/Jerusalem",
            "2026-12-08T22:30:00Z",
            "2026-12-08T22:00:00Z",
            "2026-12-09T21:59:59Z",
            ["00:00", "23:00"],
        ),
        # The day the clocks go forward has 23 hours.
        (
            "Asia/Jerusalem",
            "2026-03-27T09:00:00Z",
            "2026-03-26T22:00:00Z",
            "2026-03-27T20:59:59Z",
            None,
        ),
        ("UTC", "2026-12-08T22:30:00Z", "2026-12-08T00:00:00Z", "2026-12-08T23:59:59Z", None),
        (
            "America/New_York",
            "2026-12-09T03:00:00Z",
            "2026-12-08T05:00:00Z",
            "2026-12-09T04:59:59Z",
            None,
        ),
    ],
)
def test_today_is_the_day_in_the_app_time_zone(
    tmp_path, monkeypatch, zone, now, first, last, times
):
    monkeypatch.setenv("APP_TIME_ZONE", zone)
    services = Services(
        slots=[
            slot("2026-12-08T21:59:00Z", "P1"),  # 23:59 on the 8th in Israel
            slot("2026-12-08T22:00:00Z", "P1"),
            slot("2026-12-09T21:00:00Z", "P2"),
            slot("2026-12-09T22:00:00Z", "P3"),  # 00:00 on the 10th in Israel
        ]
    )
    result = Setup(tmp_path, services, now=now).tools.todays_appointments(TOKEN)
    params = services.requests[0].url.params
    assert (params["from"], params["to"]) == (first, last)
    if times is not None:
        assert [a.time for a in result.appointments] == times


@pytest.mark.parametrize("status", [401, 403])
@pytest.mark.parametrize(
    "call,error", [("GET /slots", AppointmentsError), ("GET /patients", RecordsError)]
)
def test_todays_appointments_passes_an_auth_failure_on(tmp_path, call, error, status):
    setup = Setup(tmp_path, Services(slots=[slot("2026-12-08T07:00:00Z", "P1")]))
    setup.services.fail[call] = status
    with pytest.raises(error) as excinfo:
        setup.tools.todays_appointments(TOKEN)
    assert excinfo.value.status == status
    assert setup.services.calls().count(call) == 1


def test_todays_appointments_of_another_therapist_are_not_reachable(tmp_path):
    setup = Setup(tmp_path, Services(slots=[slot("2026-12-08T07:00:00Z", "P1")]))
    assert setup.tools.todays_appointments(OTHER_TOKEN).count == 0


# next_appointment. NOW is Tuesday 8 December, 11:00 in Jerusalem.


def test_next_appointment_is_the_earliest_one_later_today(tmp_path):
    services = Services(
        slots=[
            slot("2026-12-09T07:00:00Z", "P2"),
            slot("2026-12-08T12:00:00Z", "P3"),
            slot("2026-12-08T10:00:00Z", "P1"),
        ]
    )
    result = Setup(tmp_path, services).tools.next_appointment(TOKEN)
    assert result == NextAppointment("יום שלישי, 08.12", "2026-12-08", "12:00", DANA_LEVI)


@pytest.mark.parametrize(
    "passed",
    ["2026-12-08T07:00:00Z", "2026-12-08T09:00:00Z"],
    ids=["earlier today", "starts right now"],
)
def test_next_appointment_skips_what_already_started(tmp_path, passed):
    services = Services(slots=[slot(passed, "P1"), slot("2026-12-09T07:00:00Z", "P2")])
    result = Setup(tmp_path, services).tools.next_appointment(TOKEN)
    assert result == NextAppointment("יום רביעי, 09.12", "2026-12-09", "09:00", DANA_COHEN)


def test_next_appointment_on_friday_is_found_on_sunday(tmp_path):
    services = Services(slots=[slot("2026-12-13T07:00:00Z", "P3")])
    setup = Setup(tmp_path, services, now="2026-12-11T09:00:00Z")
    result = setup.tools.next_appointment(TOKEN)
    assert result == NextAppointment("יום ראשון, 13.12", "2026-12-13", "09:00", YOAV)


def test_next_appointment_date_is_the_date_in_the_app_time_zone(tmp_path):
    # 22:30 UTC on the 8th is 00:30 on the 9th in Israel.
    services = Services(slots=[slot("2026-12-08T22:30:00Z", "P1")])
    result = Setup(tmp_path, services).tools.next_appointment(TOKEN)
    assert (result.date, result.time) == ("2026-12-09", "00:30")


def test_next_appointment_ignores_cancelled_and_unbooked_slots(tmp_path):
    services = Services(
        slots=[
            slot("2026-12-08T10:00:00Z"),  # free
            slot("2026-12-08T11:00:00Z", "P2", status="cancelled"),
            slot("2026-12-08T12:00:00Z", "P3"),
        ]
    )
    result = Setup(tmp_path, services).tools.next_appointment(TOKEN)
    assert (result.time, result.patient_name) == ("14:00", YOAV)


@pytest.mark.parametrize(
    "slots",
    [
        [],
        [slot("2026-12-09T07:00:00Z"), slot("2026-12-10T07:00:00Z", "P1", status="cancelled")],
        [slot("2026-12-08T07:00:00Z", "P1")],  # already passed
        [slot("2027-01-07T09:00:01Z", "P1")],  # just over 30 days ahead
    ],
    ids=["no slots", "free and cancelled", "only past", "too far"],
)
def test_next_appointment_when_none_is_found(tmp_path, slots):
    setup = Setup(tmp_path, Services(slots=slots))
    result = setup.tools.next_appointment(TOKEN)
    assert result == NoUpcomingAppointment("אין פגישה קרובה ב-30 הימים הבאים.")
    assert setup.services.calls() == ["GET /slots"]  # no names are needed


def test_next_appointment_looks_30_days_ahead(tmp_path):
    setup = Setup(tmp_path, Services(slots=[slot("2027-01-07T09:00:00Z", "P1")]))
    assert setup.tools.next_appointment(TOKEN).date == "2027-01-07"
    params = setup.services.requests[0].url.params
    assert (params["from"], params["to"]) == ("2026-12-08T09:00:00Z", "2027-01-07T09:00:00Z")


def test_next_appointment_of_another_therapist_is_not_reachable(tmp_path):
    setup = Setup(tmp_path, Services(slots=[slot("2026-12-08T12:00:00Z", "P1")]))
    assert isinstance(setup.tools.next_appointment(OTHER_TOKEN), NoUpcomingAppointment)


# get_patient_brief


@pytest.mark.parametrize(
    "patient",
    ["P1", DANA_LEVI, f"  {DANA_LEVI.replace(' ', '   ')} ", "לוידמיוני", "לוידמיוני דנה"],
    ids=["id", "full name", "extra spaces", "one word", "words in another order"],
)
def test_get_patient_brief_generates_and_saves(tmp_path, patient):
    setup = Setup(tmp_path)
    result = setup.tools.get_patient_brief(TOKEN, patient)
    assert isinstance(result, PatientBrief)
    assert (result.patient_id, result.patient_name) == ("P1", DANA_LEVI)
    assert result.brief.status == "ok"
    assert setup.services.saved == [result.brief.model_dump()]
    # Ownership is checked before the notes are read or anything is written.
    assert setup.services.calls() == [
        "GET /patients",
        "GET /patients/P1",
        "GET /patients/P1/notes",
        "PUT /patients/P1/brief",
    ]


def test_get_patient_brief_without_notes_is_not_enough_information(tmp_path):
    setup = Setup(tmp_path)
    setup.services.notes = []
    result = setup.tools.get_patient_brief(TOKEN, "P1")
    assert result.brief.status == "not_enough_information"
    assert setup.model.calls == []


def test_an_exact_full_name_wins_over_a_longer_name(tmp_path):
    setup = Setup(tmp_path, Services(patients={OWNER: {"P1": "דנה", "P2": "דנה כהןדמיוני"}}))
    assert setup.tools.get_patient_brief(TOKEN, "דנה").patient_id == "P1"


@pytest.mark.parametrize(
    "patients,query",
    [
        ({"P1": DANA_LEVI, "P2": DANA_COHEN, "P3": YOAV}, "דנה"),
        ({"P1": DANA_LEVI, "P2": DANA_LEVI}, DANA_LEVI),
    ],
    ids=["first name", "same name twice"],
)
def test_several_matches_are_returned_and_nothing_is_generated(tmp_path, patients, query):
    setup = Setup(tmp_path, Services(patients={OWNER: patients}))
    result = setup.tools.get_patient_brief(TOKEN, query)
    assert isinstance(result, Candidates)
    assert [(p.patient_id, p.display_name) for p in result.patients] == [
        ("P1", patients["P1"]),
        ("P2", patients["P2"]),
    ]
    assert setup.services.calls() == ["GET /patients"]
    assert setup.model.calls == []


@pytest.mark.parametrize(
    "patient", ["", "   ", "דנ", "לוידמיוני כהןדמיוני", "אין כזה", "../P1", "p1"]
)
def test_no_match_is_a_fixed_refusal(tmp_path, patient):
    setup = Setup(tmp_path)
    assert setup.tools.get_patient_brief(TOKEN, patient) == Refusal(NOT_FOUND)
    assert setup.services.calls() == ["GET /patients"]


def test_no_patients_is_not_found(tmp_path):
    setup = Setup(tmp_path, Services(patients={OWNER: {}}))
    assert setup.tools.get_patient_brief(TOKEN, "P1") == Refusal(NOT_FOUND)


@pytest.mark.parametrize("patient", ["P9", NOAM])
def test_get_patient_brief_tool_refuses_unowned_patient(tmp_path, patient):
    setup = Setup(tmp_path)
    assert setup.tools.get_patient_brief(TOKEN, patient) == Refusal(NOT_FOUND)
    assert setup.services.calls() == ["GET /patients"]
    assert setup.services.saved == []
    assert setup.model.calls == []


@pytest.mark.parametrize(
    "call", ["GET /patients/P1", "GET /patients/P1/notes", "PUT /patients/P1/brief"]
)
def test_get_patient_brief_tool_refuses_when_records_says_403(tmp_path, call):
    setup = Setup(tmp_path)
    setup.services.fail[call] = 403
    assert setup.tools.get_patient_brief(TOKEN, "P1") == Refusal(NO_ACCESS)
    assert setup.services.saved == []
    assert setup.services.calls().count(call) == 1


@pytest.mark.parametrize(
    "call,status",
    [
        ("GET /patients", 401),
        ("GET /patients", 403),  # the token is not a therapist's: passed on, not a refusal
        ("GET /patients/P1", 401),
        ("PUT /patients/P1/brief", 401),
        ("GET /patients/P1/notes", 500),
    ],
)
def test_get_patient_brief_passes_other_failures_on(tmp_path, call, status):
    setup = Setup(tmp_path)
    setup.services.fail[call] = status
    with pytest.raises(RecordsError) as excinfo:
        setup.tools.get_patient_brief(TOKEN, "P1")
    assert excinfo.value.status == status
    assert setup.services.saved == []


# search_handbook


def test_search_handbook_gives_title_section_and_version(tmp_path):
    [chunk] = Setup(tmp_path).tools.search_handbook(SLEEP)
    assert (chunk.doc_id, chunk.title, chunk.section, chunk.version) == (
        "sample",
        "נוהל לדוגמה",
        SLEEP,
        "2.1",
    )
    assert chunk.text


@pytest.mark.parametrize("query", [WORK, "", "  \n"], ids=["below threshold", "empty", "blank"])
def test_handbook_below_threshold_is_not_shown(tmp_path, query):
    assert Setup(tmp_path).tools.search_handbook(query) == []


def test_a_blank_query_is_not_embedded(tmp_path):
    setup = Setup(tmp_path)
    setup.tools.search_handbook("  ")
    assert setup.embedder.calls == []


# week_appointments

WEEK = "2026-12-08T07:00:00Z"  # 09:00 in Jerusalem, on Tuesday


def week(setup: Setup, first: str = "", last: str = "", token: str = TOKEN):
    return setup.tools.week_appointments(token, first, last)


def test_week_counts_only_booked_slots(tmp_path):
    services = Services(
        slots=[
            slot("2026-12-08T07:00:00Z", "P1"),
            slot("2026-12-08T08:00:00Z"),  # free
            slot("2026-12-08T10:00:00Z", "P2", status="cancelled"),
            slot("2026-12-10T12:00:00Z", "P3"),  # Thursday, in the working week
            slot("2026-12-13T07:00:00Z", "P1"),  # the next Sunday, outside it
        ]
    )
    result = week(Setup(tmp_path, services))
    assert isinstance(result, WeekAppointments)
    assert result.booked_count == 2
    assert [(a.day, a.time, a.patient_name) for a in result.appointments] == [
        ("יום שלישי, 08.12", "09:00", DANA_LEVI),
        ("יום חמישי, 10.12", "14:00", YOAV),
    ]


def test_week_range_is_capped_at_the_setting(tmp_path):
    setup = Setup(tmp_path)
    # 14 days is the default cap (ASSISTANT_WEEK_MAX_DAYS).
    assert isinstance(week(setup, "2026-12-01", "2026-12-14"), WeekAppointments)
    refusal = week(setup, "2026-12-01", "2026-12-15")
    assert refusal == Refusal(invalid_range(get_settings().assistant_week_max_days))
    assert setup.services.requests[0].url.params["to"].startswith("2026-12-14")


def test_a_too_long_range_is_refused_with_the_real_limit(tmp_path):
    # The refusal gives the limit in days, not the current week.
    message = week(Setup(tmp_path), "2026-12-01", "2026-12-15").message
    assert f"ועד {get_settings().assistant_week_max_days} ימים" in message
    assert "השבוע הנוכחי" not in message


def test_the_whole_working_week_is_counted_through_thursday(tmp_path):
    # Sunday 6 to Thursday 10 December: 2 + 2 + 2 + 2 + 3 booked, the last one late on Thursday.
    slots = [
        slot("2026-12-06T07:00:00Z", "P1"),
        slot("2026-12-06T12:00:00Z", "P2"),
        slot("2026-12-07T07:00:00Z", "P1"),
        slot("2026-12-07T12:00:00Z", "P2"),
        slot("2026-12-08T07:00:00Z", "P1"),
        slot("2026-12-08T12:00:00Z", "P2"),
        slot("2026-12-09T07:00:00Z", "P1"),
        slot("2026-12-09T12:00:00Z", "P2"),
        slot("2026-12-10T07:00:00Z", "P1"),
        slot("2026-12-10T12:00:00Z", "P2"),
        slot("2026-12-10T20:30:00Z", "P3"),  # 22:30 in Jerusalem on Thursday
    ]
    result = week(Setup(tmp_path, Services(slots=slots)))
    assert result.booked_count == 11
    assert result.appointments[-1].day == "יום חמישי, 10.12"
    assert result.appointments[-1].time == "22:30"
    assert result.period == "יום ראשון, 06.12 עד יום חמישי, 10.12"


def test_a_slot_just_after_midnight_belongs_to_the_next_day_locally(tmp_path):
    # 22:30 UTC on Saturday 12 December is 00:30 on Sunday 13 December in Jerusalem.
    services = Services(slots=[slot("2026-12-12T22:30:00Z", "P1")])
    result = week(Setup(tmp_path, services), "2026-12-13", "2026-12-13")
    assert [(a.day, a.time) for a in result.appointments] == [("יום ראשון, 13.12", "00:30")]
    assert result.period == "יום ראשון, 13.12"


def test_todays_result_names_its_day_in_words(tmp_path):
    result = Setup(tmp_path).tools.todays_appointments(TOKEN)
    assert result.day == "יום שלישי, 08.12"


@pytest.mark.parametrize(
    "first,last",
    [
        ("2026-12-10", "2026-12-08"),  # reversed
        ("2026-12-08", ""),  # only one side given
        ("", "2026-12-10"),
        ("08-12-2026", "2026-12-10"),  # not YYYY-MM-DD
        ("2026-1-8", "2026-12-10"),
        ("2026-02-30", "2026-03-02"),  # no such day
        ("today", "tomorrow"),
    ],
)
def test_week_bad_range_is_refused(tmp_path, first, last):
    setup = Setup(tmp_path)
    limit = get_settings().assistant_week_max_days
    assert week(setup, first, last) == Refusal(invalid_range(limit))
    assert setup.services.requests == []  # nothing is read for a refused range


def test_week_tool_takes_no_therapist_id(tmp_path):
    assert list(inspect.signature(AssistantTools.week_appointments).parameters)[1:] == [
        "token",
        "first",
        "last",
    ]
    [spec] = [t["toolSpec"] for t in TOOL_CONFIG["tools"] if t["toolSpec"]["name"] == "week_appointments"]
    assert list(spec["inputSchema"]["json"]["properties"]) == ["from", "to"]


def test_week_tool_forwards_only_the_callers_token(tmp_path, monkeypatch):
    monkeypatch.setenv("SUMMARY_SERVICE_SECRET", "service-secret-not-for-tools")
    services = Services(slots=[slot(WEEK, "P1")])
    services.patient_notes["P1"] = [recording(WEEK, "draft")]
    setup = Setup(tmp_path, services)
    week(setup)
    assert services.calls() == ["GET /slots", "GET /patients", "GET /patients/P1/notes"]
    for request in services.requests:
        assert request.headers["authorization"] == f"Bearer {TOKEN}"
        assert "x-service-secret" not in request.headers
        assert "service-secret-not-for-tools" not in str(request.headers)


@pytest.mark.parametrize(
    "status,expected",
    [
        ("uploaded", "processing"),
        ("transcribing", "processing"),
        ("summarizing", "processing"),
        ("draft", "ready"),
        ("approved", "approved"),
        ("failed", "failed"),
        (None, "none"),  # no recording at all
    ],
)
def test_summary_status_maps_each_state(tmp_path, status, expected):
    services = Services(slots=[slot(WEEK, "P1")])
    if status:
        services.patient_notes["P1"] = [recording(WEEK, status)]
    [appointment] = week(Setup(tmp_path, services)).appointments
    assert appointment.summary_status == expected


@pytest.mark.parametrize(
    "recordings,expected",
    [
        ([("withdrawn", WEEK)], "none"),  # withdrawn does not count
        ([("failed", WEEK)], "failed"),
        ([("failed", WEEK), ("approved", WEEK)], "approved"),  # a live one wins
        ([("withdrawn", WEEK), ("draft", WEEK)], "ready"),
        ([("approved", "2026-12-08T08:00:00Z")], "none"),  # another appointment's
    ],
)
def test_failed_and_withdrawn_notes_are_not_a_summary(tmp_path, recordings, expected):
    services = Services(slots=[slot(WEEK, "P1")])
    services.patient_notes["P1"] = [
        recording(appointment, status, number)
        for number, (status, appointment) in enumerate(recordings)
    ]
    [appointment] = week(Setup(tmp_path, services)).appointments
    assert appointment.summary_status == expected


def written(appointment_id: str | None, number: int = 9, from_brief: bool = False) -> dict:
    """A written note, as records-service returns it, optionally linked to a meeting."""
    return {
        **recording(appointment_id, "approved", number),
        "type": "written",
        "appointment_id": appointment_id,
        "from_brief": from_brief,
    }


def test_a_linked_written_note_closes_the_meeting(tmp_path):
    services = Services(slots=[slot(WEEK, "P1")])
    services.patient_notes["P1"] = [written(WEEK)]
    [appointment] = week(Setup(tmp_path, services)).appointments
    assert appointment.summary_status == "approved"


def test_a_linked_note_from_a_brief_does_not_close_the_meeting(tmp_path):
    services = Services(slots=[slot(WEEK, "P1")])
    services.patient_notes["P1"] = [written(WEEK, from_brief=True)]
    [appointment] = week(Setup(tmp_path, services)).appointments
    assert appointment.summary_status == "none"


def test_a_written_note_without_an_appointment_id_does_not_close_a_meeting(tmp_path):
    services = Services(slots=[slot(WEEK, "P1")])
    services.patient_notes["P1"] = [written(None)]
    [appointment] = week(Setup(tmp_path, services)).appointments
    assert appointment.summary_status == "none"


def test_a_written_note_linked_to_another_meeting_does_not_close_this_one(tmp_path):
    services = Services(slots=[slot(WEEK, "P1")])
    services.patient_notes["P1"] = [written("2026-12-08T08:00:00Z")]
    [appointment] = week(Setup(tmp_path, services)).appointments
    assert appointment.summary_status == "none"


def test_a_processing_recording_still_wins_over_a_linked_written_note(tmp_path):
    services = Services(slots=[slot(WEEK, "P1")])
    services.patient_notes["P1"] = [written(WEEK), recording(WEEK, "transcribing", 1)]
    [appointment] = week(Setup(tmp_path, services)).appointments
    assert appointment.summary_status == "processing"


def test_a_failed_recording_with_a_linked_written_note_is_approved(tmp_path):
    services = Services(slots=[slot(WEEK, "P1")])
    services.patient_notes["P1"] = [recording(WEEK, "failed", 1), written(WEEK)]
    [appointment] = week(Setup(tmp_path, services)).appointments
    assert appointment.summary_status == "approved"


def test_a_meeting_with_only_a_linked_written_note_is_not_counted_without_summary(tmp_path):
    services = Services(slots=[slot("2026-12-06T07:00:00Z", "P1"), slot("2026-12-07T07:00:00Z", "P1")])
    services.patient_notes["P1"] = [written("2026-12-06T07:00:00Z")]
    result = week(Setup(tmp_path, services))
    assert result.without_summary == len(result.missing_summaries) == 1


def test_week_output_has_no_summary_text(tmp_path):
    services = Services(slots=[slot(WEEK, "P1")])
    services.patient_notes["P1"] = [recording(WEEK, "approved")]
    result = week(Setup(tmp_path, services))
    text = json.dumps(asdict(result), ensure_ascii=False)
    assert SECRET_TEXT not in text
    assert "homework" not in text and "note_id" not in text


def test_week_refuses_when_notes_are_forbidden(tmp_path):
    # P404 is not this therapist's patient, so records-service answers 403 for the notes.
    services = Services(slots=[slot(WEEK, "P404")])
    assert week(Setup(tmp_path, services)) == Refusal(NO_ACCESS)


@pytest.mark.parametrize(
    "clock,first,last",
    [
        ("2026-12-08T09:00:00Z", "2026-12-06", "2026-12-10"),  # Tuesday
        ("2026-12-12T10:00:00Z", "2026-12-06", "2026-12-10"),  # Saturday: the week is the same
        ("2026-12-13T10:00:00Z", "2026-12-13", "2026-12-17"),  # Sunday: a new week
    ],
)
def test_week_sunday_to_thursday_default(tmp_path, clock, first, last):
    setup = Setup(tmp_path, now=clock)
    result = week(setup)
    assert (result.range_from, result.range_to) == (first, last)


def test_week_list_is_capped_at_50_with_truncated_flag(tmp_path):
    slots = [slot(f"2026-12-08T{6 + i // 6:02d}:{(i % 6) * 10:02d}:00Z", "P1") for i in range(55)]
    services = Services(slots=slots)
    services.patient_notes["P1"] = [recording(slots[54]["start_time"], "approved")]
    result = week(Setup(tmp_path, services))
    assert result.booked_count == 55
    assert len(result.appointments) == 50
    assert result.truncated is True
    # The counts cover all 55, including the approved one that is past the cap.
    assert (result.with_summary, result.approved_count) == (1, 1)


def test_week_list_under_the_cap_is_not_truncated(tmp_path):
    result = week(Setup(tmp_path, Services(slots=[slot(WEEK, "P1")])))
    assert result.truncated is False


def test_processing_is_not_counted_in_with_summary(tmp_path):
    slots = [
        slot("2026-12-08T07:00:00Z", "P1"),
        slot("2026-12-08T08:00:00Z", "P2"),
        slot("2026-12-08T09:00:00Z", "P3"),
        slot("2026-12-08T10:00:00Z", "P1"),
    ]
    services = Services(slots=slots)
    services.patient_notes = {
        "P1": [recording("2026-12-08T07:00:00Z", "summarizing")],  # processing
        "P2": [recording("2026-12-08T08:00:00Z", "draft", 2)],  # ready
        "P3": [recording("2026-12-08T09:00:00Z", "approved", 3)],  # approved
    }
    result = week(Setup(tmp_path, services))
    assert result.booked_count == 4
    assert (result.with_summary, result.approved_count, result.processing_count) == (2, 1, 1)
    # NOW is 09:00 UTC: the processing one has started; the one at 10:00 with no recording has not, so it is not counted.
    assert result.without_summary == 1


# All tools


def _run_all(setup: Setup, token: str) -> list:
    return [
        setup.tools.todays_appointments(token),
        setup.tools.get_patient_brief(token, "P1"),
        setup.tools.search_handbook(SLEEP),
        setup.tools.week_appointments(token, "", ""),
    ]


def test_the_assistant_has_these_ten_tools():
    public = {name for name in vars(AssistantTools) if not name.startswith("_")}
    # Not tools, and never offered to the model: the number check reads handbook_versions, and
    # patients_named fills the reply's list of patients and find_patient
    # resolves the patient of meetings_missing_summary.
    assert public - {"handbook_versions", "patients_named", "find_patient"} == set(TOOLS)


def test_tools_take_no_therapist_id():
    arguments = {
        name: list(inspect.signature(getattr(AssistantTools, name)).parameters)[1:]
        for name in TOOLS
    }
    # `report` and `retrieved` only collect ids and numbers for the trace.
    assert arguments == {
        "todays_appointments": ["token"],
        "next_appointment": ["token"],
        "get_patient_brief": ["token", "patient", "report"],
        "search_handbook": ["query", "retrieved"],
        "week_appointments": ["token", "first", "last"],
        "list_patients": ["token"],
        "patient_overview": ["token", "patient"],
        "list_patient_sources": ["token", "patient"],
        "list_clinic_files": ["token"],
        "meetings_missing_summary": ["token", "patient"],
    }


def test_tools_forward_only_the_callers_token(tmp_path, monkeypatch):
    monkeypatch.setenv("SUMMARY_SERVICE_SECRET", "service-secret-not-for-tools")
    setup = Setup(tmp_path, Services(slots=[slot("2026-12-08T07:00:00Z", "P1")]))
    _run_all(setup, TOKEN)
    assert len(setup.services.requests) == 9
    for request in setup.services.requests:
        assert request.headers["authorization"] == f"Bearer {TOKEN}"
        assert "cookie" not in request.headers
        assert "x-service-secret" not in request.headers
        assert "service-secret-not-for-tools" not in str(request.headers)


def test_assistant_has_no_write_tools(tmp_path):
    setup = Setup(tmp_path, Services(slots=[slot("2026-12-08T07:00:00Z", "P1")]))
    _run_all(setup, TOKEN)
    writes = [call for call in setup.services.calls() if not call.startswith("GET ")]
    assert writes == ["PUT /patients/P1/brief"]


def test_tool_results_and_logs_show_no_names_or_content(tmp_path, caplog):
    caplog.set_level(logging.DEBUG)
    setup = Setup(tmp_path, Services(slots=[slot("2026-12-08T07:00:00Z", "P1")]))
    results = [*_run_all(setup, TOKEN), setup.tools.get_patient_brief(TOKEN, "דנה")]
    shown = repr(results[:2] + results[3:]) + caplog.text
    for secret in (*NAMES, TOKEN, "משפט מהרשומה"):
        assert secret not in shown


@pytest.mark.parametrize(
    "outcome", [403, 500, httpx.ReadTimeout("boom")], ids=["403", "500", "timeout"]
)
def test_tool_errors_carry_no_names_or_token(tmp_path, caplog, outcome):
    caplog.set_level(logging.DEBUG)
    setup = Setup(tmp_path)
    setup.services.fail["GET /patients"] = outcome
    with pytest.raises(RecordsError) as excinfo:
        setup.tools.get_patient_brief(TOKEN, DANA_LEVI)
    shown = "".join(traceback.format_exception(excinfo.value)) + caplog.text
    for secret in (*NAMES, TOKEN):
        assert secret not in shown


# The meetings without a summary, for the "write a summary" buttons


def test_missing_summaries_are_past_booked_meetings_that_are_not_ready_or_approved(tmp_path):
    # NOW is Tuesday 08.12 at 09:00 UTC. The definition is the one of without_summary: not ready, not approved.
    slots = [
        slot("2026-12-06T07:00:00Z", "P1"),  # no recording
        slot("2026-12-07T07:00:00Z", "P2"),  # ready
        slot("2026-12-07T09:00:00Z", "P3"),  # approved
        slot("2026-12-07T11:00:00Z", "P1"),  # processing
        slot("2026-12-08T07:00:00Z", "P3"),  # failed
        slot("2026-12-08T12:00:00Z", "P2"),  # not started yet: never listed
    ]
    services = Services(slots=slots)
    services.patient_notes = {
        "P2": [recording("2026-12-07T07:00:00Z", "draft", 2)],
        "P3": [
            recording("2026-12-07T09:00:00Z", "approved", 3),
            recording("2026-12-08T07:00:00Z", "failed", 4),
        ],
        "P1": [recording("2026-12-07T11:00:00Z", "summarizing", 5)],
    }
    result = week(Setup(tmp_path, services))
    assert [(m.patient_name, m.when, m.patient_id, m.slot_id) for m in result.missing_summaries] == [
        (DANA_LEVI, "יום ראשון, 06.12, 09:00", "P1", "2026-12-06T07:00:00Z"),
        (DANA_LEVI, "יום שני, 07.12, 13:00", "P1", "2026-12-07T11:00:00Z"),
        (YOAV, "יום שלישי, 08.12, 09:00", "P3", "2026-12-08T07:00:00Z"),
    ]
    # The count is the number of buttons: the future meeting (no recording yet) is not counted.
    assert result.without_summary == len(result.missing_summaries) == 3


def test_missing_summaries_are_capped_and_skip_a_meeting_without_a_known_patient(tmp_path):
    slots = [slot(f"2026-12-07T{6 + i // 6:02d}:{(i % 6) * 10:02d}:00Z", "P1") for i in range(14)]
    slots.append(slot("2026-12-07T05:00:00Z", status="booked"))  # booked, patient unknown
    result = week(Setup(tmp_path, Services(slots=slots)))
    assert len(result.missing_summaries) == 10
    assert all(m.patient_name == DANA_LEVI for m in result.missing_summaries)


def test_without_summary_counts_only_meetings_that_started_and_keeps_the_true_total_past_the_button_cap(tmp_path):
    # 14 started meetings and 3 not yet started, none with a recording.
    started = [slot(f"2026-12-07T{6 + i // 6:02d}:{(i % 6) * 10:02d}:00Z", "P1") for i in range(14)]
    future = [slot(f"2026-12-09T{8 + i:02d}:00:00Z", "P2") for i in range(3)]
    result = week(Setup(tmp_path, Services(slots=started + future)))
    assert result.booked_count == 17
    assert result.without_summary == 14  # the model reports 14, not 17 and not the 10 buttons
    assert len(result.missing_summaries) == 10


def test_a_future_meeting_without_a_recording_is_not_counted(tmp_path):
    result = week(Setup(tmp_path, Services(slots=[slot("2026-12-09T08:00:00Z", "P1")])))
    assert result.booked_count == 1
    assert (result.without_summary, result.missing_summaries) == (0, [])


# meetings_missing_summary: read only, the redirect to the new-summary page


def written(appointment_id: str | None, from_brief: bool = False) -> dict:
    """A written note of the therapist, linked to a meeting or not."""
    return {**recording(appointment_id or "x", "approved"), "type": "written", "appointment_id": appointment_id, "from_brief": from_brief}


def test_meetings_missing_summary_lists_several_meetings_newest_first_with_their_ids(tmp_path):
    # NOW is Tuesday 08.12 at 09:00 UTC.
    services = Services(
        slots=[
            slot("2026-12-01T07:00:00Z", "P1"),  # no summary
            slot("2026-12-03T07:00:00Z", "P1"),  # a written summary linked to it
            slot("2026-12-06T07:00:00Z", "P1"),  # only a brief saved as a note: still missing
            slot("2026-12-07T07:00:00Z", "P1"),  # a recording being processed: still missing
            slot("2026-12-07T09:00:00Z", "P1", status="cancelled"),
            slot("2026-12-08T07:00:00Z", "P2"),  # another patient
            slot("2026-12-09T07:00:00Z", "P1"),  # not started yet
        ]
    )
    services.patient_notes["P1"] = [
        written("2026-12-03T07:00:00Z"),
        written("2026-12-06T07:00:00Z", from_brief=True),
        recording("2026-12-07T07:00:00Z", "summarizing", 2),
    ]
    setup = Setup(tmp_path, services)

    result = setup.tools.meetings_missing_summary(TOKEN, DANA_LEVI)

    assert result.message == WRITE_SUMMARY_REDIRECT
    assert result.missing_count == 3
    assert [(m.patient_name, m.when, m.patient_id, m.slot_id) for m in result.meetings] == [
        (DANA_LEVI, "יום שני, 07.12, 09:00", "P1", "2026-12-07T07:00:00Z"),
        (DANA_LEVI, "יום ראשון, 06.12, 09:00", "P1", "2026-12-06T07:00:00Z"),
        (DANA_LEVI, "יום שלישי, 01.12, 09:00", "P1", "2026-12-01T07:00:00Z"),
    ]
    assert [c for c in setup.services.calls() if not c.startswith("GET ")] == []


def test_meetings_missing_summary_with_none_missing_says_so_with_the_name(tmp_path):
    services = Services(slots=[slot("2026-12-03T07:00:00Z", "P1"), slot("2026-12-07T07:00:00Z", "P1")])
    services.patient_notes["P1"] = [written("2026-12-03T07:00:00Z"), recording("2026-12-07T07:00:00Z", "draft", 2)]

    result = Setup(tmp_path, services).tools.meetings_missing_summary(TOKEN, DANA_LEVI)

    assert result.message == ALL_MEETINGS_HAVE_SUMMARY.format(name=DANA_LEVI) == f"לכל הפגישות של {DANA_LEVI} כבר יש סיכום."
    assert (result.missing_count, result.meetings) == (0, [])


def test_meetings_missing_summary_without_a_meeting_that_started(tmp_path):
    services = Services(slots=[slot("2026-12-09T07:00:00Z", "P1")])

    result = Setup(tmp_path, services).tools.meetings_missing_summary(TOKEN, DANA_LEVI)

    assert result.message == NO_STARTED_MEETINGS.format(name=DANA_LEVI)
    assert (result.missing_count, result.meetings) == (0, [])


@pytest.mark.parametrize("who", ["מישהו שלא קיים", NOAM])
def test_meetings_missing_summary_for_an_unknown_patient_is_not_found_and_reads_nothing(tmp_path, who):
    setup = Setup(tmp_path, Services(slots=[slot("2026-12-07T07:00:00Z", "P1")]))

    assert setup.tools.meetings_missing_summary(TOKEN, who) == Refusal(NOT_FOUND)
    assert setup.services.calls() == ["GET /patients"]


def test_meetings_missing_summary_is_capped_and_keeps_the_true_count(tmp_path):
    slots = [slot(f"2026-12-0{1 + i // 6}T{6 + i % 6:02d}:00:00Z", "P1") for i in range(14)]

    result = Setup(tmp_path, Services(slots=slots)).tools.meetings_missing_summary(TOKEN, DANA_LEVI)

    assert result.missing_count == 14
    assert len(result.meetings) == 10
    assert result.meetings[0].slot_id == max(s["slot_id"] for s in slots)


def test_the_redirect_text_is_fixed():
    assert WRITE_SUMMARY_REDIRECT == (
        "אני יכול לכתוב רק תקציר לפני פגישה, על סמך הסיכומים הקיימים. "
        "סיכום פגישה נכתב על ידך (או נוצר מהקלטה). כדי ליצור סיכום, היכנס/י לדף המטופל/ת:"
    )
