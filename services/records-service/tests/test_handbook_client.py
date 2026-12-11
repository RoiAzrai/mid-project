"""The records→ai client. ai-service is a fake transport: one attempt, no retries, and every failure
the caller shows is a fixed message (the client never passes on a body)."""

import httpx
import pytest

from config import get_settings
from handbook_client import HandbookIndexClient, HandbookRejected, HandbookUnavailable

SECRET = "handbook-test-secret-0123456789abcdef"


def client_for(handler, monkeypatch: pytest.MonkeyPatch, secret: str | None = SECRET) -> HandbookIndexClient:
    monkeypatch.setenv("AI_URL", "http://ai.test")
    if secret is None:
        monkeypatch.delenv("HANDBOOK_SERVICE_SECRET", raising=False)
    else:
        monkeypatch.setenv("HANDBOOK_SERVICE_SECRET", secret)
    return HandbookIndexClient(get_settings(), httpx.MockTransport(handler))


def test_replace_sends_the_secret_and_returns_the_ai_answer(monkeypatch):
    seen = {}

    def handler(request: httpx.Request) -> httpx.Response:
        seen["header"] = request.headers["X-Service-Secret"]
        seen["path"] = request.url.path
        return httpx.Response(200, json={"status": "ok"})

    result = client_for(handler, monkeypatch).replace([{"name": "a.md"}])
    assert result == {"status": "ok"}
    assert seen == {"header": SECRET, "path": "/internal/handbook"}


def test_replace_shows_the_ai_detail_on_a_refusal(monkeypatch):
    client = client_for(lambda r: httpx.Response(422, json={"detail": "fixed"}), monkeypatch)
    with pytest.raises(HandbookRejected) as refused:
        client.replace([])
    assert refused.value.detail == "fixed"


def test_replace_gives_an_empty_detail_when_the_refusal_has_no_json(monkeypatch):
    client = client_for(lambda r: httpx.Response(422, text="<html>"), monkeypatch)
    with pytest.raises(HandbookRejected) as refused:
        client.replace([])
    assert refused.value.detail == ""


def test_replace_is_unavailable_on_a_server_error(monkeypatch):
    client = client_for(lambda r: httpx.Response(500, text="boom"), monkeypatch)
    with pytest.raises(HandbookUnavailable):
        client.replace([])


def test_replace_is_unavailable_when_the_answer_is_not_json(monkeypatch):
    client = client_for(lambda r: httpx.Response(200, text="not json"), monkeypatch)
    with pytest.raises(HandbookUnavailable):
        client.replace([])


def test_replace_is_unavailable_when_the_answer_is_not_an_object(monkeypatch):
    client = client_for(lambda r: httpx.Response(200, json=["list"]), monkeypatch)
    with pytest.raises(HandbookUnavailable):
        client.replace([])


def test_replace_is_unavailable_when_the_connection_fails(monkeypatch):
    def down(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("refused")

    with pytest.raises(HandbookUnavailable):
        client_for(down, monkeypatch).replace([])


def test_no_call_is_made_without_a_secret(monkeypatch):
    def never(request: httpx.Request) -> httpx.Response:
        raise AssertionError("no request may leave without the secret")

    with pytest.raises(HandbookUnavailable):
        client_for(never, monkeypatch, secret=None).replace([])


def test_status_is_read_from_the_ai_service(monkeypatch):
    client = client_for(lambda r: httpx.Response(200, json={"generation": 3}), monkeypatch)
    assert client.status() == {"generation": 3}
