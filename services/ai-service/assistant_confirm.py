"""POST /assistant/actions/{proposal_id}/confirm and /cancel, for the therapist who owns the proposal.

There is no model here. The therapist's button is the only way a proposal runs, and it runs at
most once: the confirm is one conditional update, and the save follows only if that update held.

Statuses. 200 success (2xx); 401 not logged in and 403 not a therapist (4xx client errors); 404 no
such proposal under this therapist or this session (4xx); 409 already confirmed, cancelled,
replaced or expired, or its parameters do not match their hash (4xx); 403 or 401 again when
records-service refuses the save, and 409 when it answers 409 (4xx); 502 anything else that
fails before the save, or records-service refused it (5xx server error): its body has
`"outcome": "not_saved"`. 502 with `"outcome": "unknown"` (5xx server error) is different: the request to records-service may have been
received (timeout, lost connection, a 5xx answer), so the note may exist. A 4xx is never retried. Nothing here
logs a request or response body, or the text of a proposal.
"""

import logging
import uuid

from fastapi import Depends, FastAPI, HTTPException, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field

from assistant_actions import (
    ACTION_SAVE_SUMMARY,
    SESSION_ID,
    ActionsError,
    ActionStore,
    Conflict,
    NotFound,
    Proposal,
    SaveSummaryParams,
    params_hash,
)
from auth import Principal, require_role
from records_client import RecordsClient, RecordsError

logger = logging.getLogger(__name__)

# What the therapist is told when the save did not happen. Fixed text: never a service's answer.
SAVE_FORBIDDEN = "אין הרשאה לשמור את הסיכום אצל המטופל/ת הזה/זו. לא נשמר דבר."
SAVE_CONFLICT = "הסיכום לא נשמר כי הרשומה מתנגשת עם רשומה קיימת. אפשר לבקש הצעה חדשה."
SAVE_FAILED = "השמירה נכשלה ולא נשמר דבר. אפשר לבקש הצעה חדשה."
# The outcome is not known: the note may have been saved.
SAVE_UNKNOWN = "לא התקבל אישור שהסיכום נשמר. בדקו ברשימת הסיכומים של המטופל/ת לפני שמבקשים הצעה חדשה."
NOT_AVAILABLE = "השמירה לא זמינה כרגע."


class ActionBody(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    # The conversation id the proposal was made under.
    session_id: str = Field(pattern=f"^{SESSION_ID.pattern}$")


class Done(BaseModel):
    proposal_id: str
    status: str


class _Respond(Exception):
    """Carries a ready response out of a helper."""

    def __init__(self, response: JSONResponse):
        super().__init__()
        self.response = response


def _not_saved(detail: str) -> _Respond:
    """502 (5xx server error) from this route, marked: nothing was sent to records-service, or it
    refused. A 502 without this mark (a proxy's, for example) leaves the outcome unknown to the caller."""
    return _Respond(JSONResponse(status_code=502, content={"detail": detail, "outcome": "not_saved"}))


def _proposal(request: Request, principal: Principal, proposal_id: str, body: ActionBody) -> Proposal:
    """The therapist's own proposal of this conversation. Anything else is 404."""
    actions: ActionStore = request.app.state.actions
    if not actions.configured:
        raise _not_saved(NOT_AVAILABLE)
    try:
        uuid.UUID(proposal_id)
        return actions.get(principal.therapist_id, proposal_id, body.session_id)
    except (ValueError, NotFound):
        raise HTTPException(404, "Not found") from None
    except ActionsError:
        raise _not_saved(NOT_AVAILABLE) from None


def _save_error(status: int | None) -> Exception:
    if status == 401:
        return HTTPException(401, "Not authenticated", headers={"WWW-Authenticate": "Bearer"})
    if status == 403:
        return HTTPException(403, SAVE_FORBIDDEN)
    if status == 409:
        return HTTPException(409, SAVE_CONFLICT)
    return _not_saved(SAVE_FAILED)


def add_confirm_routes(app: FastAPI) -> None:
    @app.exception_handler(_Respond)
    def respond(_: Request, exc: _Respond) -> JSONResponse:
        return exc.response

    def token_of(request: Request) -> str:
        # require_role has already verified the header.
        return request.headers["authorization"].split(" ", 1)[1]

    @app.post("/assistant/actions/{proposal_id}/confirm", response_model=Done)
    def confirm(
        proposal_id: str,
        body: ActionBody,
        request: Request,
        principal: Principal = Depends(require_role("therapist")),
    ) -> Done | JSONResponse:
        actions: ActionStore = request.app.state.actions
        proposal = _proposal(request, principal, proposal_id, body)
        # Only these checks run before the update; the update's own condition decides the rest.
        if proposal.action != ACTION_SAVE_SUMMARY or proposal.status != "pending" or proposal.params is None:
            raise HTTPException(409, "Conflict")
        params = proposal.params
        # A stored proposal that does not hold valid parameters is never run.
        try:
            valid = SaveSummaryParams.model_validate(params)
        except ValueError:
            raise HTTPException(409, "Conflict") from None
        if params_hash(params) != proposal.params_hash:
            raise HTTPException(409, "Conflict")
        try:
            actions.confirm(proposal)  # 409 for the second press: the condition holds once
        except Conflict:
            raise HTTPException(409, "Conflict") from None
        except ActionsError:
            raise _not_saved(NOT_AVAILABLE) from None
        records: RecordsClient = request.app.state.records
        try:
            records.create_summary_note(token_of(request), valid.patient_id, valid.text, valid.homework)
        except Exception as exc:
            # Only a 4xx answer proves that nothing was saved. A timeout, a lost connection, a 5xx
            # answer or anything else may have come after records-service created the note.
            status = exc.status if isinstance(exc, RecordsError) else None
            if status is not None and 400 <= status < 500:
                _finish(actions, proposal, "failed")
                logger.warning("Assistant save refused: service_status=%s", status)
                raise _save_error(status) from None
            _finish(actions, proposal, "unknown")
            logger.warning("Assistant save outcome unknown: error=%s service_status=%s", type(exc).__name__, status)
            return JSONResponse(status_code=502, content={"detail": SAVE_UNKNOWN, "outcome": "unknown"})
        _finish(actions, proposal, "executed")
        return Done(proposal_id=proposal.proposal_id, status="executed")

    @app.post("/assistant/actions/{proposal_id}/cancel")
    def cancel(
        proposal_id: str,
        body: ActionBody,
        request: Request,
        principal: Principal = Depends(require_role("therapist")),
    ) -> Done:
        actions: ActionStore = request.app.state.actions
        proposal = _proposal(request, principal, proposal_id, body)
        try:
            actions.cancel(proposal)
        except Conflict:
            raise HTTPException(409, "Conflict") from None
        except ActionsError:
            raise _not_saved(NOT_AVAILABLE) from None
        return Done(proposal_id=proposal.proposal_id, status="cancelled")


def _finish(actions: ActionStore, proposal: Proposal, status: str) -> None:
    """If this fails the row stays "confirmed": the save is never run a second time."""
    try:
        actions.finish(proposal, status)
    except (ActionsError, Conflict):
        logger.warning("Assistant could not record the result of a proposal")
