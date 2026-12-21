"""POST /patients/{patient_id}/brief, for the therapist who owns the patient.

records-service decides who owns the patient: every call carries the therapist's own token, and
its 401 or 403 is passed on. Anything else that fails is a 502 with a fixed body. No request or
response body is logged or quoted in an error.
"""

import logging

from fastapi import Depends, FastAPI, HTTPException, Request
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer

from auth import require_role
from brief_graph import BriefReport
from brief_writer import PROMPT_VERSION
from records_client import RecordsError
from schemas import Brief
from vector_store import DATABASE_DOWN, VectorStoreError

logger = logging.getLogger(__name__)

_bearer = HTTPBearer(auto_error=False)


def _error(records_status: int | None) -> HTTPException:
    """records-service's 401 or 403 with the same status; anything else is a 502."""
    if records_status == 401:
        return HTTPException(401, "Not authenticated", headers={"WWW-Authenticate": "Bearer"})
    if records_status == 403:
        return HTTPException(403, "Forbidden")
    return HTTPException(502, "Brief failed")


def add_brief_routes(app: FastAPI) -> None:
    @app.post("/patients/{patient_id}/brief", dependencies=[Depends(require_role("therapist"))])
    def generate_brief(
        patient_id: str,
        request: Request,
        credentials: HTTPAuthorizationCredentials = Depends(_bearer),
    ) -> Brief:
        state = request.app.state
        trace = state.tracing.start_brief(state.brief_model_id, PROMPT_VERSION)
        report = BriefReport()
        try:
            brief = state.brief_graph.run(credentials.credentials, patient_id, report)
        except Exception as exc:
            # The type only: botocore and pydantic messages can quote the text.
            error_type = type(exc).__name__
            status = exc.status if isinstance(exc, RecordsError) else None
            logger.warning("Brief failed: error=%s records_status=%s", error_type, status)
            trace.finish(report, error_type=error_type)
            if isinstance(exc, VectorStoreError):
                raise HTTPException(502, DATABASE_DOWN) from None
            raise _error(status) from None
        trace.finish(report, brief=brief)
        return brief
