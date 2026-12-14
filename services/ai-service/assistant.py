"""POST /assistant/messages, for a therapist.

Who the caller is comes from the verified token only: the body is the recent messages, and any
other field is refused. The token goes on to records-service and appointments-service, and their
401 or 403 is passed on. Anything else that fails is a 502 with a fixed body. No request or
response body is logged or quoted in an error. Nothing is kept between requests.

The handler is a plain function, so it runs in a worker thread and a slow reply holds up no one.
"""

import logging

from fastapi import Depends, FastAPI, HTTPException, Request
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from pydantic import ValidationError

from assistant_actions import ActionsError, ActionStore
from assistant_graph import AssistantReport
from assistant_model import PROMPT_VERSION
from auth import Principal, require_role
from schemas import AssistantReply, AssistantRequest
from service_client import ServiceError
from summarizer import InvalidOutput

logger = logging.getLogger(__name__)

_bearer = HTTPBearer(auto_error=False)


# The body is read here, after the role check, and validated by hand: a caller who is not a
# therapist learns nothing about it, and a 422 never echoes the input.
async def _therapists_body(
    request: Request, principal: Principal = Depends(require_role("therapist"))
) -> tuple[Principal, bytes]:
    return principal, await request.body()


def _error(service_status: int | None) -> HTTPException:
    """A service's 401 or 403 with the same status; anything else is a 502."""
    if service_status == 401:
        return HTTPException(401, "Not authenticated", headers={"WWW-Authenticate": "Bearer"})
    if service_status == 403:
        return HTTPException(403, "Forbidden")
    return HTTPException(502, "Assistant failed")


def _replace_pending(actions: ActionStore, therapist_id: str) -> None:
    """A new message from the therapist replaces their pending proposals: an old card cannot be
    confirmed any more. If the table cannot be reached the chat goes on, so a reading question
    never fails because of it; a proposal made in the same message fails the same way."""
    if not actions.configured:
        return
    try:
        actions.replace_pending(therapist_id)
    except ActionsError:
        logger.warning("Assistant could not replace the pending proposals")


def add_assistant_routes(app: FastAPI) -> None:
    @app.post("/assistant/messages")
    def send_message(
        request: Request,
        therapist_body: tuple[Principal, bytes] = Depends(_therapists_body),
        credentials: HTTPAuthorizationCredentials = Depends(_bearer),
    ) -> AssistantReply:
        state = request.app.state
        principal, body = therapist_body
        try:
            chat = AssistantRequest.model_validate_json(body)
        except ValidationError:
            raise HTTPException(422, "Invalid request") from None
        messages = chat.messages
        if len(messages) > state.settings.assistant_max_messages:
            raise HTTPException(422, "Invalid request")

        _replace_pending(state.actions, principal.therapist_id)
        trace = state.tracing.start_assistant(state.assistant_model_id, PROMPT_VERSION)
        report = AssistantReport()
        try:
            reply = state.assistant_graph.run(
                credentials.credentials, messages, report, principal.therapist_id, chat.session_id
            )
        except Exception as exc:
            # The type only: botocore and pydantic messages can quote the text.
            error_type = type(exc).__name__
            status = exc.status if isinstance(exc, ServiceError) else None
            # A code such as "empty_text": never model text or tool arguments.
            reason = exc.reason if isinstance(exc, InvalidOutput) else None
            logger.warning(
                "Assistant failed: error=%s service_status=%s reason=%s", error_type, status, reason
            )
            trace.finish(report, error_type=error_type, error_reason=reason)
            raise _error(status) from None
        trace.finish(report)
        return reply
