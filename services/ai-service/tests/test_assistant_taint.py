"""`tainted` is set after a tool that returns free text written by others, and only then.
Nothing reads the flag yet."""

import pytest
from assistant_fakes import DANA_LEVI, TOKEN, Services, slot
from test_assistant_graph import Setup, assistant_env  # noqa: F401  (the fixture is autouse)
from test_assistant_read_tools import NOTES

from assistant_graph import ARGUMENTS, AssistantReport, _Request, _ToolCall
from schemas import ChatMessage

PATIENT = {"patient": DANA_LEVI}
TAINTING = [
    ("patient_notes_for_summary", PATIENT),
    ("get_patient_brief", PATIENT),
    ("search_handbook", {"query": "שינה"}),
    ("list_patient_sources", PATIENT),
]
OTHER = [
    ("list_patients", {}),
    ("patient_overview", PATIENT),
    ("list_clinic_files", {}),
    ("todays_appointments", {}),
    ("next_appointment", {}),
    ("week_appointments", {"from": "", "to": ""}),
]


def setup_for(tmp_path) -> Setup:
    services = Services(slots=[slot("2026-12-08T07:00:00Z", "P1")])
    services.patient_notes["P1"] = NOTES
    return Setup(tmp_path, services=services)


def request_for() -> _Request:
    return _Request(TOKEN, AssistantReport())


def run_tool(setup: Setup, request: _Request, name: str, arguments: dict) -> None:
    call = _ToolCall("id", name, ARGUMENTS[name].model_validate(arguments))
    setup.graph._run_tool(request, call)


def test_a_new_request_is_not_tainted():
    assert request_for().tainted is False


@pytest.mark.parametrize(("name", "arguments"), TAINTING)
def test_the_flag_is_true_after_a_tool_that_returns_text_written_by_others(tmp_path, name, arguments):
    request = request_for()
    run_tool(setup_for(tmp_path), request, name, arguments)
    assert request.tainted is True


@pytest.mark.parametrize(("name", "arguments"), OTHER)
def test_the_flag_stays_false_after_other_tools(tmp_path, name, arguments):
    request = request_for()
    run_tool(setup_for(tmp_path), request, name, arguments)
    assert request.tainted is False


def test_the_flag_is_true_after_the_handbook_first_search(tmp_path):
    request = request_for()
    messages = [ChatMessage(role="user", content="מה כתוב בנוהל על שינה?")]
    assert setup_for(tmp_path).graph._handbook_first(request, messages)
    assert request.tainted is True


def test_the_flag_stays_false_when_the_message_is_not_a_handbook_question(tmp_path):
    request = request_for()
    messages = [ChatMessage(role="user", content="שלום")]
    assert setup_for(tmp_path).graph._handbook_first(request, messages) == []
    assert request.tainted is False
