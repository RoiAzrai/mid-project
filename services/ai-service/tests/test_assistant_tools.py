import inspect
import logging
import traceback

import httpx
import pytest
from assistant_fakes import (
    DANA_COHEN,
    DANA_LEVI,
    NOAM,
    OTHER_TOKEN,
    OWNER,
    TOKEN,
    YOAV,
    Services,
    at,
    slot,
)
from brief_fakes import BRIEF_ENV, HANDBOOK, FakeModel
from rag_fakes import SLEEP, WORK, FakeEmbedder

from appointments_client import AppointmentsClient, AppointmentsError
from assistant_tools import (
    NO_ACCESS,
    NOT_FOUND,
    AssistantTools,
    Candidates,
    PatientBrief,
    Refusal,
)
from brief_graph import BriefGraph
from brief_writer import BriefWriter
from config import get_settings
from rag_index import HandbookIndex, PatientRecordsIndex
from records_client import RecordsClient, RecordsError

TOOLS = ("todays_appointments", "get_patient_brief", "search_handbook")
NOW = "2026-12-08T09:00:00Z"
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


# All tools


def _run_all(setup: Setup, token: str) -> list:
    return [
        setup.tools.todays_appointments(token),
        setup.tools.get_patient_brief(token, "P1"),
        setup.tools.search_handbook(SLEEP),
    ]


def test_the_assistant_has_these_three_tools():
    public = {name for name in vars(AssistantTools) if not name.startswith("_")}
    assert public == set(TOOLS)


def test_tools_take_no_therapist_id():
    arguments = {
        name: list(inspect.signature(getattr(AssistantTools, name)).parameters)[1:]
        for name in TOOLS
    }
    # `report` and `retrieved` only collect ids and numbers for the trace.
    assert arguments == {
        "todays_appointments": ["token"],
        "get_patient_brief": ["token", "patient", "report"],
        "search_handbook": ["query", "retrieved"],
    }


def test_tools_forward_only_the_callers_token(tmp_path, monkeypatch):
    monkeypatch.setenv("SUMMARY_SERVICE_SECRET", "service-secret-not-for-tools")
    setup = Setup(tmp_path, Services(slots=[slot("2026-12-08T07:00:00Z", "P1")]))
    _run_all(setup, TOKEN)
    assert len(setup.services.requests) == 6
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
