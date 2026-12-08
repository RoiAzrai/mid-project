"""The call to ai-service. Neither the request nor the response body is ever logged."""

from typing import Annotated

import httpx
from pydantic import AfterValidator, BaseModel, ConfigDict, Field, ValidationError

from config import Settings


def _one_line(value: str) -> str:
    if value.splitlines() != [value]:
        raise ValueError("line breaks are not allowed")
    return value


HomeworkTask = Annotated[str, Field(min_length=1, max_length=500), AfterValidator(_one_line)]


class Summary(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    summary: str = Field(min_length=1, max_length=20_000)
    homework: list[HomeworkTask] = Field(max_length=20)


class SummaryError(Exception):
    """No usable summary. `retry` only for a 5xx, a timeout or an unreachable service."""

    def __init__(self, error_code: str, retry: bool = False):
        super().__init__(error_code)
        self.error_code = error_code
        self.retry = retry


class SummaryClient:
    def __init__(self, settings: Settings, transport: httpx.BaseTransport | None = None):
        self._secret = settings.summary_service_secret
        self._client = httpx.Client(
            base_url=settings.ai_url,
            timeout=settings.summary_timeout_seconds,
            transport=transport,
        )

    @property
    def configured(self) -> bool:
        return self._secret is not None and bool(self._secret.get_secret_value())

    def summarize(self, note_id: str, turns: list[dict]) -> Summary:
        body = {
            "note_id": note_id,
            "transcript": [{"speaker": turn["speaker"], "text": turn["text"]} for turn in turns],
        }
        try:
            response = self._client.post(
                "/internal/summaries",
                json=body,
                headers={"X-Service-Secret": self._secret.get_secret_value()},
            )
        except httpx.TransportError:  # includes every timeout
            raise SummaryError("summary_failed", retry=True) from None
        if response.status_code != 200:
            raise SummaryError("summary_failed", retry=response.is_server_error)
        try:
            return Summary.model_validate_json(response.content)
        except ValidationError:
            # The error quotes the response, so it goes no further than this.
            raise SummaryError("summary_invalid") from None
