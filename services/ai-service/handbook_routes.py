"""POST /internal/handbook and GET /internal/handbook/status, for records-service only.

Both need the handbook secret (X-Service-Secret): a user token and the summary secret do not open
them. Neither the request nor the response body is logged, and no error quotes a document.
"""

import hmac

from fastapi import Depends, FastAPI, HTTPException, Request
from pydantic import BaseModel, ConfigDict, ValidationError

from embedder import EmbeddingError
from handbook_loader import HandbookDocument, HandbookError
from vector_store import DATABASE_DOWN, VectorStoreError

INVALID = "הבקשה לא תקינה."
# A model failure is a 502, as in every new ai-service route (build plan, decision 9).
EMBEDDING_FAILED = "לא הצלחנו לעדכן את מאגר הנוהלים כרגע. נסו שוב מאוחר יותר."


def require_handbook_secret(request: Request) -> None:
    """401 unless X-Service-Secret matches the handbook secret."""
    configured = request.app.state.settings.handbook_service_secret
    expected = configured.get_secret_value().encode() if configured else b""
    # Header bytes arrive decoded as latin-1.
    sent = request.headers.get("x-service-secret", "").encode("latin-1")
    if not expected or not hmac.compare_digest(sent, expected):
        raise HTTPException(401, "Not authenticated")


class _Documents(BaseModel):
    model_config = ConfigDict(extra="forbid")

    documents: list[HandbookDocument]


# The body is read after the secret and validated by hand, so a caller without the secret learns
# nothing and a 422 never echoes the input.
async def authorized_body(request: Request, _: None = Depends(require_handbook_secret)) -> bytes:
    return await request.body()


def add_handbook_routes(app: FastAPI) -> None:
    @app.post("/internal/handbook")
    def replace(request: Request, body: bytes = Depends(authorized_body)) -> dict:
        try:
            data = _Documents.model_validate_json(body)
        except ValidationError:
            raise HTTPException(422, INVALID) from None
        index = request.app.state.handbook_index
        try:
            return index.replace(data.documents)
        except HandbookError as error:
            raise HTTPException(422, str(error)) from None
        except EmbeddingError:
            raise HTTPException(502, EMBEDDING_FAILED) from None
        except VectorStoreError:
            raise HTTPException(502, DATABASE_DOWN) from None

    @app.get("/internal/handbook/status", dependencies=[Depends(require_handbook_secret)])
    def status(request: Request) -> dict:
        return request.app.state.handbook_index.status()
