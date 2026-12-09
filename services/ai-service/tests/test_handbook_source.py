"""The first search asks records-service for the handbook set. Only a set comes back as a set; any
other answer is None, and the caller falls back. Fictional content, fake transport."""

import logging

import httpx
import pytest

from config import get_settings
from handbook_source import RecordsHandbookSource

SECRET = "handbook-secret-test-only-0123456789"
DOCUMENT = {"name": "procedure.md", "text": "## סעיף\nתוכן\n", "title": "נוהל", "version": "1"}


@pytest.fixture(autouse=True)
def records_env(monkeypatch):
    monkeypatch.setenv("RECORDS_URL", "http://records.test")
    monkeypatch.setenv("HANDBOOK_SERVICE_SECRET", SECRET)


def source(handler) -> RecordsHandbookSource:
    return RecordsHandbookSource(get_settings(), httpx.MockTransport(handler))


def test_the_set_comes_from_records_with_the_secret_header():
    seen = {}

    def handler(request: httpx.Request) -> httpx.Response:
        seen["path"] = request.url.path
        seen["secret"] = request.headers.get("x-service-secret")
        return httpx.Response(200, json={"documents": [DOCUMENT]})

    documents = source(handler).fetch()
    assert seen == {"path": "/internal/handbook/documents", "secret": SECRET}
    assert [(d.name, d.title, d.version) for d in documents] == [("procedure.md", "נוהל", "1")]


@pytest.mark.parametrize(
    "response",
    [
        httpx.Response(404, json={"detail": "not here"}),
        httpx.Response(500, text="boom"),
        httpx.Response(200, json=["not", "a", "set"]),
        httpx.Response(200, json={"documents": [DOCUMENT], "extra": 1}),
        httpx.Response(200, json={"documents": [{"name": "x.pdf", "text": "## ס\nת"}]}),
        httpx.Response(200, content=b"<html>"),
    ],
    ids=["404", "500", "not a set", "extra key", "bad document", "not json"],
)
def test_an_answer_that_is_not_a_usable_set_is_none(response):
    assert source(lambda request: response).fetch() is None


def test_an_empty_set_is_none():
    assert source(lambda request: httpx.Response(200, json={"documents": []})).fetch() is None


def test_unreachable_records_is_none():
    def handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("refused")

    assert source(handler).fetch() is None


def test_nothing_configured_is_none_and_nothing_is_asked(monkeypatch):
    asked = []

    def handler(request: httpx.Request) -> httpx.Response:
        asked.append(request)
        return httpx.Response(200, json={"documents": [DOCUMENT]})

    monkeypatch.delenv("HANDBOOK_SERVICE_SECRET")
    assert source(handler).fetch() is None
    monkeypatch.setenv("HANDBOOK_SERVICE_SECRET", SECRET)
    monkeypatch.delenv("RECORDS_URL")
    assert source(handler).fetch() is None
    assert asked == []


def test_a_failure_is_logged_without_the_body_or_the_secret(caplog):
    caplog.set_level(logging.WARNING)
    source(lambda request: httpx.Response(500, text="סוד של מטופל")).fetch()
    source(lambda request: httpx.Response(200, json={"documents": [{"name": "סוד.md"}]})).fetch()
    text = caplog.text
    assert "records-service answered 500" in text
    assert "סוד" not in text
    assert SECRET not in text
