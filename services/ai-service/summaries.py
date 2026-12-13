"""POST /internal/summaries, for records-service only.

Neither the request nor the response body is ever logged, and no error quotes them.
"""

import hmac
import logging

from fastapi import Depends, FastAPI, HTTPException, Request
from pydantic import ValidationError

from schemas import Summary, SummaryRequest
from summarizer import PROMPT_VERSION, parse_summary

logger = logging.getLogger(__name__)


def require_service_secret(request: Request) -> None:
    """401 unless X-Service-Secret matches. A user token is never looked at."""
    configured = request.app.state.settings.summary_service_secret
    expected = configured.get_secret_value().encode() if configured else b""
    # Header bytes arrive decoded as latin-1.
    sent = request.headers.get("x-service-secret", "").encode("latin-1")
    if not expected or not hmac.compare_digest(sent, expected):
        raise HTTPException(401, "Not authenticated")


# The body is read here, after the secret, and validated by hand: a caller without the secret
# learns nothing, and a 422 never echoes the input.
async def authorized_body(
    request: Request, _: None = Depends(require_service_secret)
) -> bytes:
    return await request.body()


def _invalid() -> HTTPException:
    return HTTPException(422, "Invalid request")


def add_summary_routes(app: FastAPI) -> None:
    @app.post("/internal/summaries")
    def summarize(request: Request, body: bytes = Depends(authorized_body)) -> Summary:
        try:
            data = SummaryRequest.model_validate_json(body)
        except ValidationError:
            raise _invalid() from None
        settings = request.app.state.settings
        if sum(len(turn.text) for turn in data.transcript) > settings.summary_max_transcript_chars:
            raise _invalid()

        summarizer = request.app.state.summarizer
        trace = request.app.state.tracing.start(
            data.note_id, data.transcript, summarizer.model_id, PROMPT_VERSION
        )
        usage = None
        tool_retries = 0
        try:
            response = summarizer.converse(data.transcript)
            usage = response.get("usage")
            tool_retries = response.get("tool_retries", 0)
            summary = parse_summary(response)
        except Exception as exc:
            # The type only: botocore and pydantic messages can quote the text.
            error_type = type(exc).__name__
            logger.warning("Summary failed: note_id=%s error=%s", data.note_id, error_type)
            trace.finish(usage, error_type=error_type, tool_retries=tool_retries)
            raise HTTPException(502, "Summary failed") from None
        trace.finish(usage, summary=summary, tool_retries=tool_retries)
        return summary
