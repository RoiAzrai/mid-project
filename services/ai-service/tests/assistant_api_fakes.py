"""Fake Bedrock and services behind the real app, for the assistant route. All fictional."""

import copy
from datetime import UTC, datetime, time
from zoneinfo import ZoneInfo

from assistant_fakes import OWNER, TOKEN, Services, slot
from brief_api_fakes import API_ENV, FakeBedrockRuntime
from brief_fakes import FakeModel
from conftest import bearer
from fastapi.testclient import TestClient

from main import create_app

URL = "/assistant/messages"
THERAPIST = bearer(TOKEN)
APP_ENV = {**API_ENV, "APPOINTMENTS_URL": "http://appointments.test"}


def user(content: str = "מה יש היום?") -> dict:
    return {"role": "user", "content": content}


def assistant(content: str = "במה אפשר לעזור?") -> dict:
    return {"role": "assistant", "content": content}


def todays_slot(patient_id: str = "P1") -> dict:
    """A booked slot at noon today, whatever the day the test runs on."""
    zone = ZoneInfo("Asia/Jerusalem")
    noon = datetime.combine(datetime.now(zone).date(), time(12), zone).astimezone(UTC)
    return slot(noon.strftime("%Y-%m-%dT%H:%M:%SZ"), patient_id)


def services() -> Services:
    own = Services()
    own.slots[OWNER] = [todays_slot()]
    return own


class Bedrock(FakeBedrockRuntime):
    """One client for all three uses: `answers` are the assistant's, `writer` writes the briefs."""

    def __init__(self, *answers, writer: dict | Exception | None = None):
        super().__init__(*([writer] if writer else []))
        self.assistant = FakeModel(*answers)

    def converse(self, **kwargs):
        names = [tool["toolSpec"]["name"] for tool in kwargs["toolConfig"]["tools"]]
        if names == ["record_brief"]:
            return super().converse(**copy.deepcopy(kwargs))
        return self.assistant.converse(**kwargs)


def make_assistant(
    monkeypatch, *, bedrock=None, backend: Services | None = None, exporter=None, actions_table=None, **env
) -> TestClient:
    """A configured app. A value of None removes a setting."""
    for key, value in {**APP_ENV, **env}.items():
        if value is None:
            monkeypatch.delenv(key, raising=False)
        else:
            monkeypatch.setenv(key, value)
    backend = backend or services()
    return TestClient(
        create_app(
            bedrock_client=bedrock,
            span_exporter=exporter,
            records_transport=backend.transport,
            appointments_transport=backend.transport,
            actions_table=actions_table,
        )
    )
