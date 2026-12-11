"""The clinic handbook documents from records-service, read on the first search after a start.

Nothing here logs a body, and a failure is only logged by its kind: the caller falls back to the
repo folder. The secret is sent as a header and never logged.
"""

import logging

import httpx
from pydantic import BaseModel, ConfigDict, ValidationError

from config import Settings
from handbook_loader import HandbookDocument

logger = logging.getLogger(__name__)


class _Documents(BaseModel):
    model_config = ConfigDict(extra="forbid")

    documents: list[HandbookDocument]


class RecordsHandbookSource:
    def __init__(self, settings: Settings, transport: httpx.BaseTransport | None = None):
        self._url = settings.records_url
        self._secret = settings.handbook_service_secret
        self._timeout = settings.handbook_fetch_timeout_seconds
        self._transport = transport

    def fetch(self) -> list[HandbookDocument] | None:
        """The documents, or None: nothing configured, none stored, unreachable or not a set."""
        if not self._url or not self._secret:
            return None
        try:
            with httpx.Client(transport=self._transport, timeout=self._timeout) as client:
                response = client.get(
                    f"{self._url.rstrip('/')}/internal/handbook/documents",
                    headers={"X-Service-Secret": self._secret.get_secret_value()},
                )
        except httpx.HTTPError:
            logger.warning("handbook: records-service cannot be reached")
            return None
        if response.status_code != 200:
            logger.warning("handbook: records-service answered %s", response.status_code)
            return None
        try:
            body = _Documents.model_validate_json(response.content)
        except ValidationError:
            logger.warning("handbook: records-service answer is not a document set")
            return None
        return body.documents or None
