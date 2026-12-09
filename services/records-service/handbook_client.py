"""The calls to ai-service's handbook API. One attempt each: a 4xx is never retried, and a 5xx or a
timeout is an error the caller shows as a fixed message. Nothing here logs a body or the secret.
"""

import httpx

from config import Settings


class HandbookRejected(Exception):
    """ai-service refused the set (422). `detail` is its fixed message, or empty."""

    def __init__(self, detail: str):
        super().__init__("rejected")
        self.detail = detail


class HandbookUnavailable(Exception):
    """No answer, a timeout, a 5xx, or an answer that is not the one expected."""


class HandbookIndexClient:
    def __init__(self, settings: Settings, transport: httpx.BaseTransport | None = None):
        self._secret = settings.handbook_service_secret
        self._client = httpx.Client(
            base_url=settings.ai_url,
            timeout=settings.handbook_timeout_seconds,
            transport=transport,
        )

    def replace(self, documents: list[dict]) -> dict:
        """Indexes this whole set in place of the current one. Returns ai-service's status."""
        return self._send("POST", "/internal/handbook", json={"documents": documents})

    def status(self) -> dict:
        return self._send("GET", "/internal/handbook/status")

    def _send(self, method: str, path: str, json: dict | None = None) -> dict:
        if self._secret is None or not self._secret.get_secret_value():
            raise HandbookUnavailable()
        try:
            response = self._client.request(
                method,
                path,
                json=json,
                headers={"X-Service-Secret": self._secret.get_secret_value()},
            )
        except httpx.TransportError:  # includes every timeout
            raise HandbookUnavailable() from None
        if response.status_code == 422:
            raise HandbookRejected(_detail(response))
        if response.status_code != 200:
            raise HandbookUnavailable()
        try:
            body = response.json()
        except ValueError:
            raise HandbookUnavailable() from None
        if not isinstance(body, dict):
            raise HandbookUnavailable()
        return body


def _detail(response: httpx.Response) -> str:
    try:
        detail = response.json().get("detail")
    except (ValueError, AttributeError):
        return ""
    return detail if isinstance(detail, str) else ""
