"""One call to another service, always with the caller's own token.

Nothing here logs, and no error carries a token or a request or response body.
"""

from typing import TypeVar

import httpx
from pydantic import TypeAdapter, ValidationError

from config import Settings

T = TypeVar("T")

SUCCESS_STATUSES = (200, 201, 204)


class ServiceError(Exception):
    """The call failed. `status` is what the service answered, or None without an answer."""

    service = "service"

    def __init__(self, status: int | None = None):
        super().__init__(f"{self.service} call failed (status={status})")
        self.status = status


class ServiceClient:
    error: type[ServiceError] = ServiceError

    def __init__(
        self,
        settings: Settings,
        base_url: str | None,
        transport: httpx.BaseTransport | None = None,
    ):
        self._configured = bool(base_url)
        self._max_tries = settings.service_max_tries
        self._client = httpx.Client(
            base_url=base_url or "",
            timeout=settings.service_timeout_seconds,
            transport=transport,
        )

    def _request(
        self,
        method: str,
        token: str,
        path: str,
        *,
        params: dict | None = None,
        json: dict | None = None,
    ) -> bytes:
        """The body of a 200, 201 or 204. A GET with a 5xx, a timeout or no connection is tried
        again; a write (POST, PUT, PATCH, DELETE) is sent once, so it can never run twice."""
        if not self._configured:
            raise self.error()
        tries = self._max_tries if method.upper() == "GET" else 1
        for _ in range(tries):
            status = None
            try:
                response = self._client.request(
                    method,
                    path,
                    params=params,
                    json=json,
                    headers={"Authorization": f"Bearer {token}"},
                )
            except httpx.TransportError:  # includes every timeout
                pass
            else:
                if response.status_code in SUCCESS_STATUSES:
                    return response.content
                status = response.status_code
                if not response.is_server_error:
                    break
        raise self.error(status)

    def _parse(self, shape: type[T], content: bytes) -> T:
        try:
            return TypeAdapter(shape).validate_json(content)
        except ValidationError:
            # The error quotes the response, so it goes no further than this.
            raise self.error(200) from None
