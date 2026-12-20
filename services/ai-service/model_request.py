"""What a Converse request may carry, by model. Everything else about the request is the same for every
model. There are three forms:
- The Nova form (any ID that matches neither pattern, such as an ARN): temperature and a forced tool.
- The Sonnet 5.5 form (_NO_SAMPLING): no temperature, no forced tool choice, lowest thinking.
- The Haiku 5 form (_NO_TEMPERATURE, decision 53): no temperature, everything else as for Nova.
Amazon Nova works by changing BEDROCK_CHAT_MODEL_ID alone. Another model that needs one of the other
forms must match its pattern.

Claude Sonnet 5.5 rejects (HTTP 400) a temperature, a forced tool choice and thinking "disabled", and it
thinks by default. For it the request drops the temperature and the forced choice, and asks for the
lowest thinking setting, "between_tools" (the thinking blocks that can still come back are ignored by
the parsers). Docs: https://platform.claude.com/docs/en/models/sonnet-5-5/migration-guide
"""

import logging
import re
import time
from collections.abc import Callable

logger = logging.getLogger(__name__)

# The foundation model ID or a geographic inference profile of it (us., eu., ...).
_NO_SAMPLING = re.compile(r"^(?:[a-z]{2,6}\.)?anthropic\.claude-sonnet-5(?:-|$)")
# Claude Haiku 5 rejects a temperature (HTTP 400 "temperature is deprecated for this model") and accepts
# a forced tool choice. The foundation model ID or a geographic or global inference profile of it.
_NO_TEMPERATURE = re.compile(r"^(?:[a-z]{2,6}\.)?anthropic\.claude-haiku-5(?:-|$)")


def converse_request(model_id: str, request: dict) -> dict:
    """`request` as it is for Amazon Nova; for a model in _NO_SAMPLING or _NO_TEMPERATURE, its form."""
    if _NO_TEMPERATURE.match(model_id):
        adapted = dict(request)
        adapted["inferenceConfig"] = {
            key: value for key, value in request["inferenceConfig"].items() if key != "temperature"
        }
        return adapted
    if not _NO_SAMPLING.match(model_id):
        return request
    adapted = dict(request)
    adapted["inferenceConfig"] = {
        key: value for key, value in request["inferenceConfig"].items() if key != "temperature"
    }
    adapted["toolConfig"] = {
        key: value for key, value in request["toolConfig"].items() if key != "toolChoice"
    }
    adapted["additionalModelRequestFields"] = {"thinking": {"type": "between_tools"}}
    return adapted


# The retry is skipped when the first call alone took longer than this: two calls must stay inside the
# caller's timeout (records-service SUMMARY_TIMEOUT_SECONDS), and a slow model is not asked again.
TOOL_RETRY_BUDGET_SECONDS = 20.0

# Said to the model once, when it ended its turn without calling the required tool. Fixed text: nothing
# the model wrote is repeated in it.
TOOL_REMINDER = "יש לענות רק בקריאה לכלי הנדרש, בלי טקסט חופשי."


def tool_is_forced(model_id: str) -> bool:
    """True when converse_request keeps the forced tool choice, so the model cannot skip the tool."""
    return not _NO_SAMPLING.match(model_id)


def _skipped_the_tool(response: dict) -> bool:
    """The model finished its turn normally, with no tool call. A cut-off or refused answer is not this."""
    try:
        blocks = response["output"]["message"]["content"]
        return response["stopReason"] == "end_turn" and not any("toolUse" in block for block in blocks)
    except (KeyError, TypeError):
        return False


def _add_usage(first: dict | None, second: dict | None) -> dict:
    keys = {*(first or {}), *(second or {})}
    return {key: (first or {}).get(key, 0) + (second or {}).get(key, 0) for key in keys}


def with_tool_retry(model_id: str, call: Callable[[list[dict]], dict], messages: list[dict]) -> dict:
    """call(messages), and once more with TOOL_REMINDER if the model skipped the required tool.

    Only for a model that cannot be forced (Sonnet 5.5, decision 43); any other model is called once,
    as before. The answer is the second one, with the tokens of both calls in `usage` and
    `tool_retries` (0 or 1) set. A second miss, or a first call slower than TOOL_RETRY_BUDGET_SECONDS, is returned as it is, and the parser fails it.
    """
    started = time.monotonic()
    response = call(messages)
    if tool_is_forced(model_id) or not _skipped_the_tool(response):
        response["tool_retries"] = 0
        return response
    if time.monotonic() - started > TOOL_RETRY_BUDGET_SECONDS:
        logger.info("Model call not repeated: reason=no_tool_call_slow")
        response["tool_retries"] = 0
        return response
    logger.info("Model call repeated: reason=no_tool_call")
    last = messages[-1]
    reminded = [*messages[:-1], {**last, "content": [*last["content"], {"text": TOOL_REMINDER}]}]
    second = call(reminded)
    second["usage"] = _add_usage(response.get("usage"), second.get("usage"))
    second["tool_retries"] = 1
    return second
