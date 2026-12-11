"""POST /internal/handbook and GET /internal/handbook/status: the secret, the statuses, what never
leaks. Fictional content, fake embedder."""

import logging

import pytest
from rag_fakes import SLEEP, WORK, FakeEmbedder
from summary_fakes import SERVICE_SECRET as SUMMARY_SECRET
from summary_fakes import make_client

from config import get_settings
from embedder import EmbeddingError
from handbook_loader import (
    DUPLICATE_DOC_ID,
    FILE_TOO_LARGE,
    NO_SECTION,
    TOO_MANY_FILES,
)
from handbook_routes import EMBEDDING_FAILED, INVALID
from rag_index import HandbookIndex

HANDBOOK_SECRET = "handbook-secret-test-only-0123456789"
HEADERS = {"X-Service-Secret": HANDBOOK_SECRET}
URL = "/internal/handbook"
SECRET_TEXT = "סוד בדוי של המרפאה"


def document(name: str = "procedure.md", text: str | None = None) -> dict:
    return {
        "name": name,
        "text": text if text is not None else f"## {SLEEP}\nתוכן\n",
        "title": "נוהל",
        "version": "1",
    }


@pytest.fixture
def api(monkeypatch, tmp_path):
    client = make_client(monkeypatch, HANDBOOK_SERVICE_SECRET=HANDBOOK_SECRET)
    client.embedder = FakeEmbedder()
    client.app.state.handbook_index = HandbookIndex(get_settings(), client.embedder, tmp_path)
    return client


# Secret


def test_post_without_the_secret_is_401(api):
    assert api.post(URL, json={"documents": [document()]}).status_code == 401


def test_a_wrong_secret_is_401(api):
    response = api.post(URL, json={"documents": [document()]}, headers={"X-Service-Secret": "x"})
    assert response.status_code == 401


def test_the_summary_secret_does_not_open_the_handbook_routes(api):
    summary = {"X-Service-Secret": SUMMARY_SECRET}
    assert api.post(URL, json={"documents": [document()]}, headers=summary).status_code == 401
    assert api.get(f"{URL}/status", headers=summary).status_code == 401


def test_get_status_without_the_secret_is_401(api):
    assert api.get(f"{URL}/status").status_code == 401


# POST: the set


def test_post_indexes_the_set_and_answers_its_status(api):
    response = api.post(URL, json={"documents": [document()]}, headers=HEADERS)
    assert response.status_code == 200
    body = response.json()
    assert (body["indexed"], body["documents"], body["chunks"]) == (True, 1, 1)
    assert (body["generation"], body["origin"]) == (1, "posted")
    assert api.app.state.handbook_index.search([SLEEP])[0].chunk.chunk_id == "procedure#1"


def test_post_without_a_section_is_422_with_the_format(api):
    response = api.post(URL, json={"documents": [document(text=SECRET_TEXT)]}, headers=HEADERS)
    assert response.status_code == 422
    assert response.json() == {"detail": NO_SECTION}
    assert SECRET_TEXT not in response.text


def test_post_with_a_duplicate_doc_id_is_422(api):
    documents = [document("a.md"), document("a.txt")]
    response = api.post(URL, json={"documents": documents}, headers=HEADERS)
    assert response.status_code == 422
    assert response.json() == {"detail": DUPLICATE_DOC_ID}


def test_post_with_too_many_files_is_422(api):
    documents = [document(f"doc{number}.md") for number in range(21)]
    response = api.post(URL, json={"documents": documents}, headers=HEADERS)
    assert response.json() == {"detail": TOO_MANY_FILES}


def test_post_with_a_file_over_the_size_limit_is_422(api):
    text = f"## {SLEEP}\n" + "א" * 102_400  # 204,800 bytes of section, over with the header
    response = api.post(URL, json={"documents": [document(text=text)]}, headers=HEADERS)
    assert response.json() == {"detail": FILE_TOO_LARGE}


@pytest.mark.parametrize(
    "body",
    [
        b"not json",
        {"documents": [document()], "extra": 1},
        {"documents": [document("bad.pdf")]},
        {"documents": "not a list"},
    ],
    ids=["not json", "extra field", "bad name", "wrong type"],
)
def test_post_with_a_bad_body_is_422_with_a_fixed_message(api, body):
    kwargs = {"content": body} if isinstance(body, bytes) else {"json": body}
    response = api.post(URL, headers=HEADERS, **kwargs)
    assert response.status_code == 422
    assert response.json() == {"detail": INVALID}


def test_post_when_the_model_is_down_is_502_and_the_old_index_stays(api):
    api.post(URL, json={"documents": [document()]}, headers=HEADERS)
    api.embedder.error = EmbeddingError("model down")
    response = api.post(URL, json={"documents": [document("b.md", f"## {WORK}\nתוכן\n")]}, headers=HEADERS)
    assert response.status_code == 502
    assert response.json() == {"detail": EMBEDDING_FAILED}
    api.embedder.error = None
    assert api.app.state.handbook_index.search([SLEEP])[0].chunk.chunk_id == "procedure#1"


# GET: the status


def test_get_status_is_200_with_counts_and_no_text(api):
    before = api.get(f"{URL}/status", headers=HEADERS)
    assert before.status_code == 200
    assert before.json()["indexed"] is False
    api.post(URL, json={"documents": [document(text=f"## {SECRET_TEXT}\nתוכן\n")]}, headers=HEADERS)
    after = api.get(f"{URL}/status", headers=HEADERS)
    assert after.json()["documents"] == 1
    assert SECRET_TEXT not in after.text


def test_bodies_are_not_logged(api, caplog):
    caplog.set_level(logging.DEBUG)
    api.post(URL, json={"documents": [document(text=SECRET_TEXT)]}, headers=HEADERS)
    assert SECRET_TEXT not in caplog.text
    assert HANDBOOK_SECRET not in caplog.text
