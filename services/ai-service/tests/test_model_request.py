"""Claude Sonnet 5.5 (decision 43): the request leaves out what it rejects, and its thinking blocks are
not a bad shape. Any other model gets the request exactly as before."""

import pytest
from assistant_fakes import calls, model_response, says
from brief_fakes import draft, tool_response
from summary_fakes import converse_response

from assistant_graph import _parse
from assistant_model import TOOL_CONFIG as ASSISTANT_TOOLS
from assistant_model import AssistantModel
from brief_writer import BriefWriter, parse_draft
from config import Settings
from model_request import converse_request
from summarizer import Summarizer, parse_summary

SONNET = "us.anthropic.claude-sonnet-5-5"
NOVA = "amazon.nova-pro-v1:0"
FORCED = {"tools": [], "toolChoice": {"tool": {"name": "t"}}}
THINKING = {"reasoningContent": {"reasoningText": {"text": "", "signature": "sig"}}}


def request() -> dict:
    return {
        "modelId": "x",
        "inferenceConfig": {"maxTokens": 100, "temperature": 0.2},
        "toolConfig": FORCED,
    }


class FakeClient:
    def __init__(self, answer):
        self.answer, self.calls = answer, []

    def converse(self, **kwargs):
        self.calls.append(kwargs)
        return self.answer


def settings(model_id: str) -> Settings:
    return Settings(_env_file=None, aws_region="us-east-1", bedrock_chat_model_id=model_id)


@pytest.mark.parametrize("model_id", [SONNET, "anthropic.claude-sonnet-5-5", "eu.anthropic.claude-sonnet-5-5"])
def test_sonnet_gets_no_temperature_no_forced_tool_and_the_lowest_thinking(model_id):
    sent = converse_request(model_id, request())
    assert sent["inferenceConfig"] == {"maxTokens": 100}
    assert "toolChoice" not in sent["toolConfig"]
    assert sent["additionalModelRequestFields"] == {"thinking": {"type": "between_tools"}}


@pytest.mark.parametrize("model_id", [NOVA, "test.chat-model-v1:0", "anthropic.claude-3-5-sonnet-20241022-v2:0"])
def test_any_other_model_gets_the_request_unchanged(model_id):
    original = request()
    assert converse_request(model_id, original) == request()


def test_the_request_is_not_changed_in_place():
    original = request()
    converse_request(SONNET, original)
    assert original == request()


def test_the_assistant_sends_sonnet_the_accepted_request_and_nova_the_old_one():
    for model_id, expect_temperature in ((SONNET, False), (NOVA, True)):
        client = FakeClient(says("שלום."))
        AssistantModel(settings(model_id), client).converse([], "today")
        [sent] = client.calls
        assert ("temperature" in sent["inferenceConfig"]) is expect_temperature
        assert ("additionalModelRequestFields" in sent) is (not expect_temperature)
        assert sent["toolConfig"] == ASSISTANT_TOOLS


def test_the_brief_writer_and_summarizer_do_not_force_a_tool_on_sonnet_only():
    for model_id, forced in ((SONNET, False), (NOVA, True)):
        brief, summary = FakeClient(tool_response(draft())), FakeClient(converse_response())
        BriefWriter(settings(model_id), brief)._call([])
        Summarizer(settings(model_id), summary).converse([])
        for client in (brief, summary):
            [sent] = client.calls
            assert ("toolChoice" in sent["toolConfig"]) is forced
            assert ("temperature" in sent["inferenceConfig"]) is forced


def test_the_chat_model_has_no_default_so_the_setting_chooses_it():
    assert Settings(_env_file=None).bedrock_chat_model_id is None


def test_a_reasoning_block_before_the_answer_is_ignored():
    answer = model_response([THINKING, {"text": "הפגישה הבאה בשמונה."}], "end_turn")
    assert _parse(answer)[1] == "הפגישה הבאה בשמונה."


def test_a_reasoning_block_before_a_tool_call_is_ignored():
    answer = calls(("todays_appointments", {}))
    answer["output"]["message"]["content"].insert(0, THINKING)
    [call] = _parse(answer)[2]
    assert call.name == "todays_appointments"


def test_a_reasoning_block_does_not_hide_the_brief_or_the_summary():
    brief = tool_response(draft())
    brief["output"]["message"]["content"].insert(0, THINKING)
    assert parse_draft(brief)[0].record_sentences
    summary = converse_response()
    summary["output"]["message"]["content"].insert(0, THINKING)
    assert parse_summary(summary).summary


# --- One more try when the model skips the required tool (Sonnet 5.5 cannot be forced) -------------

import copy  # noqa: E402

from assistant_graph import InvalidOutput as AssistantInvalidOutput  # noqa: E402
from brief_graph import BriefReport  # noqa: E402
from model_request import TOOL_REMINDER  # noqa: E402
from schemas import Turn  # noqa: E402
from summarizer import InvalidOutput  # noqa: E402
from tracing import BriefTrace, SummaryTrace  # noqa: E402

TEXT_ONLY = model_response([{"text": "SECRET-MODEL-TEXT"}], "end_turn")
TURNS = [Turn(speaker=1, text="שלום")]


class Sequence(FakeClient):
    """Answers in order, and keeps a copy of every request."""

    def __init__(self, *answers):
        self.answers, self.calls = list(answers), []

    def converse(self, **kwargs):
        self.calls.append(copy.deepcopy(kwargs))
        return copy.deepcopy(self.answers.pop(0))


def usage_of(response: dict) -> tuple[int, int]:
    return response["usage"]["inputTokens"], response["usage"]["outputTokens"]


@pytest.mark.parametrize("which", ["summary", "brief"])
def test_a_skipped_tool_is_asked_for_once_and_both_calls_are_counted(which):
    good = converse_response() if which == "summary" else tool_response(draft())
    client = Sequence(TEXT_ONLY, good)
    if which == "summary":
        response = Summarizer(settings(SONNET), client).converse(TURNS)
    else:
        response = BriefWriter(settings(SONNET), client).converse(
            [{"role": "user", "content": [{"text": "q"}]}]
        )
    first, second = client.calls
    assert first["messages"][-1]["content"][-1] != {"text": TOOL_REMINDER}
    assert second["messages"][-1]["content"][-1] == {"text": TOOL_REMINDER}
    assert second["messages"][-1]["role"] == "user"
    # Nothing the model wrote goes back to it, and the request is the same otherwise.
    assert "SECRET-MODEL-TEXT" not in repr(second)
    assert {k: v for k, v in second.items() if k != "messages"} == {k: v for k, v in first.items() if k != "messages"}
    assert response["tool_retries"] == 1
    assert usage_of(response) == (10 + good["usage"]["inputTokens"], 5 + good["usage"]["outputTokens"])
    # The answer is the second one: it parses.
    assert (parse_summary if which == "summary" else parse_draft)(response)


@pytest.mark.parametrize("which", ["summary", "brief"])
def test_a_second_miss_is_not_asked_a_third_time_and_fails_as_before(which):
    client = Sequence(TEXT_ONLY, TEXT_ONLY, TEXT_ONLY)
    if which == "summary":
        response = Summarizer(settings(SONNET), client).converse(TURNS)
    else:
        response = BriefWriter(settings(SONNET), client).converse(
            [{"role": "user", "content": [{"text": "q"}]}]
        )
    assert len(client.calls) == 2
    assert response["tool_retries"] == 1
    with pytest.raises(InvalidOutput):
        (parse_summary if which == "summary" else parse_draft)(response)


def test_a_tool_call_is_not_asked_again_and_counts_zero_retries():
    client = Sequence(converse_response())
    response = Summarizer(settings(SONNET), client).converse(TURNS)
    assert len(client.calls) == 1 and response["tool_retries"] == 0


@pytest.mark.parametrize("stop", ["max_tokens", "refusal", "content_filtered"])
def test_a_cut_off_or_refused_answer_is_not_a_skipped_tool(stop):
    client = Sequence(model_response([{"text": "x"}], stop))
    response = Summarizer(settings(SONNET), client).converse(TURNS)
    assert len(client.calls) == 1 and response["tool_retries"] == 0


@pytest.mark.parametrize("which", ["summary", "brief"])
def test_a_model_that_is_forced_keeps_the_old_behaviour_with_no_second_call(which):
    client = Sequence(TEXT_ONLY, converse_response())
    if which == "summary":
        response = Summarizer(settings(NOVA), client).converse(TURNS)
    else:
        response = BriefWriter(settings(NOVA), client).converse([{"role": "user", "content": [{"text": "q"}]}])
    assert len(client.calls) == 1
    assert response["tool_retries"] == 0
    assert client.calls[0]["toolConfig"]["toolChoice"]


def test_the_assistant_never_retries_this_way():
    client = Sequence(TEXT_ONLY, says("שלום."))
    response = AssistantModel(settings(SONNET), client).converse([{"role": "user", "content": [{"text": "q"}]}], "d")
    assert len(client.calls) == 1
    assert "tool_retries" not in response
    assert TOOL_REMINDER not in repr(client.calls)
    assert _parse(response)[1] == "SECRET-MODEL-TEXT"
    assert AssistantInvalidOutput  # the assistant still has its own recovery, in the graph


class Observation:
    def __init__(self):
        self.metadata = None

    def update(self, metadata=None, **fields):
        self.metadata = metadata

    def end(self):
        pass


@pytest.mark.parametrize("retries", [0, 1])
def test_tool_retries_is_in_the_trace_metadata(retries):
    summary, brief = Observation(), Observation()
    SummaryTrace(summary, False).finish({"inputTokens": 1}, tool_retries=retries)
    report = BriefReport()
    report.tool_retries = retries
    BriefTrace(brief, False).finish(report)
    assert summary.metadata["tool_retries"] == retries
    assert brief.metadata["tool_retries"] == retries


# --- The retry has a time budget, and the model families are matched by ID ----------------------------

import model_request  # noqa: E402
from model_request import TOOL_RETRY_BUDGET_SECONDS  # noqa: E402


def _clock(monkeypatch, first_call_seconds: float):
    """time.monotonic as the retry sees it: the first call takes this long."""
    ticks = iter([100.0, 100.0 + first_call_seconds])
    monkeypatch.setattr(model_request.time, "monotonic", lambda: next(ticks))


def test_a_slow_first_call_is_not_repeated(monkeypatch):
    _clock(monkeypatch, TOOL_RETRY_BUDGET_SECONDS + 1)
    client = Sequence(TEXT_ONLY, converse_response())
    response = Summarizer(settings(SONNET), client).converse(TURNS)
    assert len(client.calls) == 1
    assert response["tool_retries"] == 0
    with pytest.raises(InvalidOutput):
        parse_summary(response)


def test_a_fast_first_call_is_repeated(monkeypatch):
    _clock(monkeypatch, TOOL_RETRY_BUDGET_SECONDS - 1)
    client = Sequence(TEXT_ONLY, converse_response())
    response = Summarizer(settings(SONNET), client).converse(TURNS)
    assert len(client.calls) == 2
    assert response["tool_retries"] == 1
    assert parse_summary(response)


def test_the_budget_is_short_enough_for_two_calls_inside_the_records_timeout():
    assert 0 < TOOL_RETRY_BUDGET_SECONDS <= 20


def test_an_arn_style_sonnet_id_is_not_matched_and_gets_the_nova_form():
    arn = "arn:aws:bedrock:us-east-1:000000000000:inference-profile/us.anthropic.claude-sonnet-5-5"
    assert converse_request(arn, request()) == request()
    assert model_request.tool_is_forced(arn)


def test_a_sonnet_5_stop_at_max_tokens_still_fails_the_summary():
    cut_off = converse_response()
    cut_off["stopReason"] = "max_tokens"
    client = Sequence(cut_off)
    response = Summarizer(settings(SONNET), client).converse(TURNS)
    assert len(client.calls) == 1  # a cut-off answer is not a skipped tool
    with pytest.raises(InvalidOutput):
        parse_summary(response)


# --- Claude Haiku 5.5 (decision 53): no temperature, everything else as for Nova -------------------

from model_request import tool_is_forced, with_tool_retry  # noqa: E402

HAIKU_5 = ["us.anthropic.claude-haiku-5-5", "anthropic.claude-haiku-5-5", "global.anthropic.claude-haiku-5-5"]
HAIKU_4_5 = "us.anthropic.claude-haiku-4-5-20251001-v1:0"


@pytest.mark.parametrize("model_id", HAIKU_5)
def test_haiku_5_loses_only_the_temperature_and_keeps_the_forced_tool(model_id):
    original = request()
    sent = converse_request(model_id, original)
    assert sent["inferenceConfig"] == {"maxTokens": 100}
    assert sent["toolConfig"] == FORCED
    assert "additionalModelRequestFields" not in sent
    assert original == request()


@pytest.mark.parametrize("model_id", HAIKU_5)
def test_haiku_5_is_forced_and_is_called_once(model_id):
    assert tool_is_forced(model_id)
    seen = []

    def call(messages):
        seen.append(messages)
        return TEXT_ONLY.copy()

    assert with_tool_retry(model_id, call, [{"role": "user", "content": [{"text": "q"}]}])["tool_retries"] == 0
    assert len(seen) == 1


def test_haiku_4_5_is_not_matched_and_keeps_the_plain_form():
    assert converse_request(HAIKU_4_5, request()) == request()
    assert tool_is_forced(HAIKU_4_5)


def test_the_sonnet_and_nova_forms_are_not_changed_by_the_haiku_form():
    assert "toolChoice" not in converse_request(SONNET, request())["toolConfig"]
    assert converse_request(NOVA, request()) == request()
