"""The read-only tools: list_patients, patient_overview, list_patient_sources, list_clinic_files and
patient_notes_for_summary. Fictional data; every secret text is marked so a test can see it leak."""

import json
import re
from datetime import datetime
from dataclasses import asdict

import pytest
from assistant_fakes import (
    DANA_COHEN,
    DANA_LEVI,
    NOAM,
    OTHER_TOKEN,
    TOKEN,
    YOAV,
    Services,
    calls,
    says,
    slot,
    stored_note,
)
from test_assistant_graph import Setup, assistant_env  # noqa: F401  (the fixture is autouse)

from appointments_client import AppointmentsError
from assistant_graph import ARGUMENTS, NUMBERS_MESSAGE
from assistant_tools import NO_ACCESS, NOT_FOUND, Candidates, Refusal, size_text
from pydantic import ValidationError
from summarizer import InvalidOutput

WITHDRAWN_SECRET = "תוכןמשוכסודי"
DELETED_SECRET = "תוכןמחוקסודי"
CLINIC_FILES = ("list_clinic_files", {})
LONG = "א" * 400
SUMMARY_SECRET = "תוכןסיכוםשנשמר"
NOTES = [
    stored_note("written", "approved", "2026-11-03T08:00:00Z", "פגישה ראשונה, שיחה על שינה.", 1, published=True),
    stored_note("written", "draft", "2026-11-10T08:00:00Z", "טיוטה לא מאושרת", 2),
    stored_note("pdf", "approved", "2026-11-05T08:00:00Z", None, 3),
    stored_note("audio", "approved", "2026-11-20T08:00:00Z", "סיכום הקלטה מאושר", 4, appointment_id="2026-11-20T07:00:00Z"),
    stored_note("audio", "withdrawn", "2026-11-25T08:00:00Z", WITHDRAWN_SECRET, 5),
    stored_note(
        "audio", "approved", "2026-11-27T08:00:00Z", DELETED_SECRET, 6, files_deleted_at="2026-11-28T08:00:00Z"
    ),
    stored_note("written", "approved", "2026-12-01T08:00:00Z", SUMMARY_SECRET, 7, from_brief=True),
    stored_note("written", "approved", "2026-12-02T08:00:00Z", LONG, 8),
]
APPOINTMENTS = [
    slot("2026-12-01T07:00:00Z", "P1"),  # booked, before now
    slot("2026-12-15T07:00:00Z", "P1"),  # booked, upcoming
    slot("2026-12-03T07:00:00Z", "P1", status="cancelled"),
    slot("2026-12-02T07:00:00Z", "P3"),
]


def make(tmp_path, *answers, notes=None, **kwargs) -> Setup:
    services = Services(slots=list(APPOINTMENTS))
    services.patient_notes["P1"] = NOTES if notes is None else notes
    services.briefs["P1"] = {"generated_at": "2026-11-30T09:00:00Z", "status": "ok"}
    return Setup(tmp_path, *answers, services=services, **kwargs)


def tools(setup: Setup):
    return setup.graph._tools


def counts(items: list, key: str) -> dict:
    return {(c.type, getattr(c, key)): c.count for c in items}


# list_patients


def test_list_patients_gives_the_count_and_names_and_no_ids(tmp_path):
    result = tools(make(tmp_path)).list_patients(TOKEN)
    assert result.patient_count == 3
    assert [p.display_name for p in result.patients] == [DANA_LEVI, DANA_COHEN, YOAV]
    assert {p.gender for p in result.patients} == {"female"}
    assert "P1" not in json.dumps(asdict(result), ensure_ascii=False)


def test_list_patients_gives_only_the_callers_own_patients(tmp_path):
    setup = make(tmp_path)
    assert [p.display_name for p in tools(setup).list_patients(OTHER_TOKEN).patients] == [NOAM]
    assert setup.services.requests[-1].headers["authorization"] == f"Bearer {OTHER_TOKEN}"


def test_list_patients_through_the_graph_passes_the_number_check(tmp_path):
    setup = make(tmp_path, calls(("list_patients", {})), says("יש 3 מטופלים."))
    assert setup.run("כמה מטופלים יש לי?").reply == "יש 3 מטופלים."
    [result] = setup.results()
    assert result["patient_count"] == 3


def test_a_count_the_tool_did_not_give_is_refused(tmp_path):
    setup = make(tmp_path, calls(("list_patients", {})), says("יש 7 מטופלים."), says("יש 7 מטופלים."))
    assert setup.run("כמה מטופלים יש לי?").reply == NUMBERS_MESSAGE


# patient_overview


def test_patient_overview_counts_by_type_and_status(tmp_path):
    result = tools(make(tmp_path)).patient_overview(TOKEN, DANA_LEVI)
    assert result.patient_name == DANA_LEVI
    assert counts(result.notes_by_type_and_status, "status") == {
        ("note", "approved"): 2,
        ("note", "draft"): 1,
        ("pdf", "approved"): 1,
        ("summary", "approved"): 1,
    }
    assert result.notes_total == 5
    assert {c.status: c.count for c in result.recordings_by_status} == {"approved": 1, "deleted": 2}
    assert result.recordings_total == 3


def test_patient_overview_counts_appointments_and_dates(tmp_path):
    result = tools(make(tmp_path)).patient_overview(TOKEN, DANA_LEVI)
    assert (result.appointments_booked, result.appointments_cancelled_by_therapist) == (2, 1)
    assert (result.appointments_past, result.appointments_upcoming) == (1, 1)
    assert (result.first_appointment_date, result.last_appointment_date) == ("01.12.2026", "15.12.2026")
    assert (result.first_note_date, result.last_note_date) == ("03.11.2026", "02.12.2026")


def test_patient_overview_says_whether_a_brief_exists_and_its_date(tmp_path):
    setup = make(tmp_path)
    result = tools(setup).patient_overview(TOKEN, DANA_LEVI)
    assert (result.has_brief, result.brief_date) == (True, "30.11.2026")
    del setup.services.briefs["P1"]
    result = tools(setup).patient_overview(TOKEN, DANA_LEVI)
    assert (result.has_brief, result.brief_date) == (False, None)


def test_patient_overview_of_a_patient_with_nothing(tmp_path):
    result = tools(make(tmp_path)).patient_overview(TOKEN, YOAV)  # P3: notes are the default fake's one
    assert result.appointments_booked == 1
    result = tools(make(tmp_path, notes=[])).patient_overview(TOKEN, DANA_LEVI)
    assert (result.notes_total, result.recordings_total) == (0, 0)
    assert (result.first_note_date, result.last_note_date) == (None, None)


def test_patient_overview_through_the_graph_has_the_numbers_as_fields(tmp_path):
    setup = make(tmp_path, calls(("patient_overview", {"patient": DANA_LEVI})), says(f"לדנה לוידמיוני יש 2 פגישות."))
    assert "2 פגישות" in setup.run("תן לי סקירה של דנה לוידמיוני").reply
    [result] = setup.results()
    assert result["appointments_booked"] == 2
    assert "P1" not in json.dumps(result)


# list_patient_sources


def test_sources_have_type_status_date_flags_and_a_short_description(tmp_path):
    result = tools(make(tmp_path)).list_patient_sources(TOKEN, DANA_LEVI)
    assert result.source_count == 8
    by_date = {s.date: s for s in result.sources}
    first = by_date["03.11.2026"]
    assert (first.type, first.status, first.approved, first.published) == ("note", "approved", True, True)
    assert by_date["10.11.2026"].approved is False
    assert by_date["05.11.2026"].type == "pdf"
    assert by_date["20.11.2026"].type == "recording"
    assert by_date["01.12.2026"].type == "summary"
    assert len(by_date["02.12.2026"].description) == 150  # the first 150 characters
    days = [datetime.strptime(s.date, "%d.%m.%Y") for s in result.sources]
    assert days == sorted(days)  # oldest first, by day and not by text


def test_a_deleted_or_withdrawn_recording_is_only_listed_as_deleted(tmp_path):
    setup = make(tmp_path)
    result = tools(setup).list_patient_sources(TOKEN, DANA_LEVI)
    deleted = [s for s in result.sources if s.date in ("25.11.2026", "27.11.2026")]
    assert [(s.type, s.status, s.description, s.approved, s.published) for s in deleted] == [
        ("recording", "deleted", None, False, False)
    ] * 2
    everything = json.dumps(asdict(result), ensure_ascii=False)
    assert WITHDRAWN_SECRET not in everything and DELETED_SECRET not in everything
    assert "secret-key" not in everything  # no file key either


def test_the_sources_list_is_capped_but_the_count_is_not(tmp_path, monkeypatch):
    monkeypatch.setenv("ASSISTANT_SOURCES_MAX_ITEMS", "3")
    result = tools(make(tmp_path)).list_patient_sources(TOKEN, DANA_LEVI)
    assert (result.source_count, len(result.sources), result.truncated) == (8, 3, True)


# list_clinic_files


def test_clinic_files_give_the_listing_without_content_or_id(tmp_path):
    setup = make(tmp_path)
    setup.services.clinic_files = [
        {
            "id": "internal-id-1",
            "name": "cancellations.md",
            "title": "ביטולים",
            "version": "1.0",
            "size": 2048,
            "uploaded_at": "2026-12-01T10:00:00+00:00",
            "uploaded_by": "dev-t1",
        }
    ]
    result = tools(setup).list_clinic_files(TOKEN)
    assert result.file_count == 1
    # The size and the date are texts made in code: the raw size and the ISO date are not given.
    assert asdict(result.files[0]) == {
        "name": "cancellations.md",
        "title": "ביטולים",
        "version": "1.0",
        "size_text": "2 KB",
        "uploaded_text": "01.12.2026",
        "uploaded_by": "dev-t1",
    }
    assert setup.services.calls() == ["GET /clinic/files"]
    assert setup.services.requests[0].headers["authorization"] == f"Bearer {TOKEN}"


@pytest.mark.parametrize(
    ("size", "text"),
    [(0, "0 B"), (1023, "1023 B"), (1024, "1 KB"), (1536, "1.5 KB"), (2048, "2 KB"), (1100, "1.1 KB"),
     (1024**2 - 1, "1024 KB"), (1024**2, "1 MB"), (int(2.25 * 1024**2), "2.2 MB")],
)
def test_size_text_is_deterministic_with_at_most_one_decimal(size, text):
    assert size_text(size) == text


@pytest.mark.parametrize(
    ("stamp", "text"),
    [("2026-12-01T22:30:00Z", "02.12.2026"), ("2026-07-01T10:00:00+00:00", "01.07.2026"), ("2026-03-05T08:00:00", "05.03.2026")],
)
def test_the_upload_date_is_a_local_dd_mm_yyyy_text(tmp_path, stamp, text):
    setup = make(tmp_path)
    setup.services.clinic_files = [
        {"id": "x", "name": "a.md", "title": "א", "version": "1.0", "size": 1, "uploaded_at": stamp, "uploaded_by": "u"}
    ]
    assert tools(setup).list_clinic_files(TOKEN).files[0].uploaded_text == text


def test_note_dates_are_ordered_by_day_not_by_text(tmp_path):
    notes = [
        stored_note("written", "approved", "2026-01-05T08:00:00Z", "ב", 1),
        stored_note("written", "approved", "2025-12-20T08:00:00Z", "א", 2),
    ]
    overview = tools(make(tmp_path, notes=notes)).patient_overview(TOKEN, DANA_LEVI)
    assert (overview.first_note_date, overview.last_note_date) == ("20.12.2025", "05.01.2026")


def test_no_tool_result_has_an_iso_date_or_a_raw_file_size(tmp_path):
    setup = make(tmp_path)
    setup.services.clinic_files = [
        {"id": "x", "name": "a.md", "title": "א", "version": "1.0", "size": 2048,
         "uploaded_at": "2026-12-01T10:00:00+00:00", "uploaded_by": "u"}
    ]
    t = tools(setup)
    results = [
        asdict(t.list_clinic_files(TOKEN)),
        asdict(t.patient_overview(TOKEN, DANA_LEVI)),
        asdict(t.list_patient_sources(TOKEN, DANA_LEVI)),
        asdict(t.patient_notes_for_summary(TOKEN, DANA_LEVI)),
    ]
    text = json.dumps(results, ensure_ascii=False)
    assert not re.search(r"20\d\d-\d\d-\d\d", text)
    assert "2048" not in text


def test_a_file_list_with_size_and_date_texts_passes_the_number_guard(tmp_path):
    answer = "יש קבצים:\n2\n• ביטולים, גרסה 1.0, 2 KB, הועלה 01.12.2026\n• תיעוד, גרסה 2.1, 1.5 KB, הועלה 20.11.2026"
    setup = make(tmp_path, calls(CLINIC_FILES), says(answer))
    setup.services.clinic_files = [
        {"id": "x", "name": "a.md", "title": "ביטולים", "version": "1.0", "size": 2048,
         "uploaded_at": "2026-12-01T10:00:00+00:00", "uploaded_by": "u"},
        {"id": "y", "name": "b.md", "title": "תיעוד", "version": "2.1", "size": 1536,
         "uploaded_at": "2026-11-20T10:00:00+00:00", "uploaded_by": "u"},
    ]
    assert setup.run().reply == answer
    assert len(setup.model.calls) == 2  # no rewrite round


def test_an_invented_size_still_fails_the_guard_with_file_texts(tmp_path):
    answer = "• ביטולים, 2048 בתים"
    setup = make(tmp_path, calls(CLINIC_FILES), says(answer), says(answer))
    setup.services.clinic_files = [
        {"id": "x", "name": "a.md", "title": "ביטולים", "version": "1.0", "size": 2048,
         "uploaded_at": "2026-12-01T10:00:00+00:00", "uploaded_by": "u"},
    ]
    # Converted by the model: 2 KB is 2048 bytes, but "2048 bytes" is a number the tool did not give.
    assert setup.run().reply == NUMBERS_MESSAGE


def test_no_clinic_files(tmp_path):
    assert tools(make(tmp_path)).list_clinic_files(TOKEN).file_count == 0


@pytest.mark.parametrize("status", [401, 403])
def test_clinic_files_refusal_is_passed_on(tmp_path, status):
    setup = make(tmp_path)
    setup.services.fail["GET /clinic/files"] = status
    from records_client import RecordsError

    with pytest.raises(RecordsError) as raised:
        tools(setup).list_clinic_files(TOKEN)
    assert raised.value.status == status


# patient_notes_for_summary


def test_notes_for_summary_are_the_approved_notes_only_oldest_first(tmp_path):
    result = tools(make(tmp_path)).patient_notes_for_summary(TOKEN, DANA_LEVI)
    assert [(n.date, n.type) for n in result.notes] == [
        ("03.11.2026", "note"),
        ("20.11.2026", "recording"),
        ("02.12.2026", "note"),
    ]
    assert result.note_count == 3 and result.omitted_count == 0
    everything = json.dumps(asdict(result), ensure_ascii=False)
    for secret in (WITHDRAWN_SECRET, DELETED_SECRET, SUMMARY_SECRET, "טיוטה לא מאושרת"):
        assert secret not in everything


def test_notes_for_summary_leave_out_the_oldest_when_there_is_no_room(tmp_path, monkeypatch):
    monkeypatch.setenv("ASSISTANT_SUMMARY_MAX_CHARS", "420")
    result = tools(make(tmp_path)).patient_notes_for_summary(TOKEN, DANA_LEVI)
    assert [n.date for n in result.notes] == ["20.11.2026", "02.12.2026"]
    assert result.omitted_count == 1
    assert sum(len(n.text) for n in result.notes) <= 420


def test_a_summary_in_the_chat_saves_nothing(tmp_path):
    setup = make(
        tmp_path,
        calls(("patient_notes_for_summary", {"patient": DANA_LEVI})),
        says("טיוטה, לא נשמרה: פגישה על שינה."),
    )
    reply = setup.run("סכם לי את הרשומות של דנה לוידמיוני")
    assert reply.reply.startswith("טיוטה")
    assert setup.writes() == []
    assert reply.brief is None


# The same rules for every patient tool


PATIENT_TOOLS = ["patient_overview", "list_patient_sources", "patient_notes_for_summary"]


@pytest.mark.parametrize("name", PATIENT_TOOLS)
def test_an_unknown_patient_is_not_found(tmp_path, name):
    setup = make(tmp_path)
    assert getattr(tools(setup), name)(TOKEN, "מישהו שלא קיים") == Refusal(NOT_FOUND)
    assert not any("/notes" in call for call in setup.services.calls())


@pytest.mark.parametrize("name", PATIENT_TOOLS)
def test_an_ambiguous_name_gives_the_candidates_and_reads_nothing(tmp_path, name):
    setup = make(tmp_path)
    result = getattr(tools(setup), name)(TOKEN, "דנה")
    assert isinstance(result, Candidates)
    assert {p.display_name for p in result.patients} == {DANA_LEVI, DANA_COHEN}
    assert setup.services.calls() == ["GET /patients"]


@pytest.mark.parametrize("name", PATIENT_TOOLS)
@pytest.mark.parametrize("who", [NOAM, "P9"], ids=["by name", "by id"])
def test_another_therapists_patient_is_never_found_in_the_callers_list(tmp_path, name, who):
    setup = make(tmp_path)
    assert getattr(tools(setup), name)(TOKEN, who) == Refusal(NOT_FOUND)
    assert not any("P9" in call for call in setup.services.calls())


@pytest.mark.parametrize("name", PATIENT_TOOLS)
def test_a_403_from_records_for_a_patient_is_the_refusal_no_access(tmp_path, name):
    setup = make(tmp_path)
    setup.services.fail["GET /patients/P1/notes"] = 403
    assert getattr(tools(setup), name)(TOKEN, DANA_LEVI) == Refusal(NO_ACCESS)


def test_a_403_from_the_saved_brief_route_is_the_refusal_no_access(tmp_path):
    setup = make(tmp_path)
    setup.services.fail["GET /patients/P1/brief"] = 403
    assert tools(setup).patient_overview(TOKEN, DANA_LEVI) == Refusal(NO_ACCESS)


def test_a_403_from_appointments_service_is_passed_on(tmp_path):
    setup = make(tmp_path)
    setup.services.fail["GET /therapist/patients/P1/appointments"] = 403
    with pytest.raises(AppointmentsError) as raised:
        tools(setup).patient_overview(TOKEN, DANA_LEVI)
    assert raised.value.status == 403


@pytest.mark.parametrize("name", PATIENT_TOOLS)
def test_the_graph_turns_each_refusal_into_a_tool_result_without_ids(tmp_path, name):
    setup = make(tmp_path, calls((name, {"patient": NOAM})), says("אין הרשאה."))
    setup.run("מה עם נועם בדוי?")
    assert setup.results() == [{"refusal": NOT_FOUND}]
    setup = make(tmp_path, calls((name, {"patient": "דנה"})), says("למי הכוונה?"))
    setup.run("מה עם דנה?")
    assert setup.results() == [{"several_matches": [DANA_LEVI, DANA_COHEN]}]


def test_none_of_the_new_tools_writes_anything(tmp_path):
    tool_calls = [("list_patients", {}), ("list_clinic_files", {})] + [
        (name, {"patient": DANA_LEVI}) for name in PATIENT_TOOLS
    ]
    setup = make(tmp_path, calls(*tool_calls), says("בוצע."))
    setup.run("תעשה הכול")
    assert setup.writes() == []


def test_new_tools_take_no_therapist_id_and_no_extra_argument():
    for name in ("list_patients", "list_clinic_files"):
        with pytest.raises(ValidationError):
            ARGUMENTS[name].model_validate({"therapist_id": "dev-t2"})
    for name in PATIENT_TOOLS:
        with pytest.raises(ValidationError):
            ARGUMENTS[name].model_validate({"patient": "x", "therapist_id": "dev-t2"})


def test_the_graph_refuses_a_call_with_an_extra_argument(tmp_path):
    setup = make(tmp_path, calls(("list_patients", {"therapist_id": "dev-t2"})), says("סליחה."))
    setup.run("מי המטופלים?")
    result = setup.model.calls[1]["messages"][-1]["content"][0]["toolResult"]
    assert result["status"] == "error"
    assert setup.services.calls() == ["GET /patients"]  # only the lookup of the names in the reply


@pytest.mark.parametrize(
    ("utc", "local_day"),
    [("2026-12-01T22:30:00Z", "02.12.2026"), ("2026-07-01T22:30:00Z", "02.07.2026")],  # winter +2, summer +3
)
def test_note_dates_are_local_dates_not_utc_dates(tmp_path, utc, local_day):
    notes = [stored_note("written", "approved", utc, "טקסט", 1)]
    setup = make(tmp_path, notes=notes)
    assert tools(setup).list_patient_sources(TOKEN, DANA_LEVI).sources[0].date == local_day
    assert tools(setup).patient_notes_for_summary(TOKEN, DANA_LEVI).notes[0].date == local_day
    overview = tools(setup).patient_overview(TOKEN, DANA_LEVI)
    assert (overview.first_note_date, overview.last_note_date) == (local_day, local_day)
