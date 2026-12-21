"""Stage C: when the vector database fails, the brief, assistant and handbook routes answer 502 with
one fixed Hebrew message: no DSN, no host, no exception text, no row data."""

import logging

import pytest
from assistant_api_fakes import THERAPIST, URL as ASSISTANT_URL
from assistant_api_fakes import Bedrock, make_assistant, user
from brief_api_fakes import URL as BRIEF_URL
from brief_api_fakes import make_api, therapist
from assistant_fakes import says
from rag_fakes import FakeEmbedder
from summary_fakes import make_client

from config import get_settings
from rag_index import HandbookIndex
from vector_store import DATABASE_DOWN, InMemoryVectorStore, VectorStoreError

SECRET_PART = "postgresql://someone:made-up-pw@db.invalid/none ROW-SECRET"
HANDBOOK_SECRET = "handbook-secret-test-only-0123456789"
HEADERS = {"X-Service-Secret": HANDBOOK_SECRET}
EXPECTED = "השירות אינו זמין כרגע, נסו שוב בעוד מספר דקות"


def database_error(*args, **kwargs):
    raise VectorStoreError("vector database: cannot connect")


def assert_down(response) -> None:
    assert response.status_code == 502
    assert response.json() == {"detail": DATABASE_DOWN}
    for part in ("postgresql", "someone", "made-up-pw", "db.invalid", "ROW-SECRET", "VectorStoreError", "cannot connect"):
        assert part not in response.text


def test_the_message_is_the_approved_hebrew_text():
    assert DATABASE_DOWN == EXPECTED


def test_the_brief_is_502_with_the_database_message_when_the_store_fails(monkeypatch, caplog):
    monkeypatch.setattr(InMemoryVectorStore, "patient_chunks", database_error)
    with caplog.at_level(logging.DEBUG), make_api(monkeypatch) as client:
        response = client.post(BRIEF_URL, headers=therapist())
    assert_down(response)
    assert "cannot connect" not in caplog.text


def test_the_assistant_is_502_with_the_database_message_when_the_store_fails(monkeypatch):
    # The real path: a handbook question makes the graph search the handbook, which reads the store.
    monkeypatch.setattr(InMemoryVectorStore, "handbook_sections", database_error)
    with make_assistant(monkeypatch, bedrock=Bedrock(says("לא אמור להגיע לכאן"))) as client:
        response = client.post(ASSISTANT_URL, headers=THERAPIST, json={"messages": [user("מה הנוהל להכנה לפגישה?")]})
    assert_down(response)


def test_another_failure_keeps_its_own_fixed_brief_message(monkeypatch):
    def broken(*args, **kwargs):
        raise RuntimeError(SECRET_PART)

    monkeypatch.setattr(InMemoryVectorStore, "patient_chunks", broken)
    with make_api(monkeypatch) as client:
        response = client.post(BRIEF_URL, headers=therapist())
    assert (response.status_code, response.json()) == (502, {"detail": "Brief failed"})


@pytest.fixture
def handbook_api(monkeypatch, tmp_path):
    client = make_client(monkeypatch, HANDBOOK_SERVICE_SECRET=HANDBOOK_SECRET)
    store = InMemoryVectorStore()
    client.app.state.handbook_index = HandbookIndex(
        get_settings(), FakeEmbedder(), tmp_path, store=store
    )
    return client, store


def test_handbook_replace_is_502_with_the_database_message(monkeypatch, handbook_api):
    client, store = handbook_api
    monkeypatch.setattr(store, "handbook_sections", database_error)
    document = {"name": "a.md", "text": "## כותרת\nתוכן\n", "title": "נוהל", "version": "1"}
    response = client.post("/internal/handbook", json={"documents": [document]}, headers=HEADERS)
    assert_down(response)


def test_handbook_status_never_touches_the_database(monkeypatch, handbook_api):
    client, store = handbook_api
    monkeypatch.setattr(store, "handbook_sections", database_error)
    assert client.get("/internal/handbook/status", headers=HEADERS).status_code == 200


def test_the_handbook_secret_is_still_checked_first(monkeypatch, handbook_api):
    client, store = handbook_api
    monkeypatch.setattr(store, "handbook_sections", database_error)
    assert client.get("/internal/handbook/status").status_code == 401
