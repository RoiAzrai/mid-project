"""The handbook index: a new set replaces the old one only when it is fully built, the cache of
section vectors, and the first search after a start. Fictional content, fake embedder."""

import pytest
from rag_fakes import SLEEP, WORK, FakeEmbedder

from config import get_settings
from embedder import EmbeddingError
from handbook_loader import HandbookDocument, HandbookError, TOO_MANY_CHUNKS
from rag_index import HandbookIndex


def doc(doc_id: str, *sections: str) -> HandbookDocument:
    body = "".join(f"## {section}\nתוכן של {section}\n" for section in sections)
    return HandbookDocument(
        name=f"{doc_id}.md",
        text=f"---\ndoc_id: {doc_id}\ntitle: נוהל {doc_id}\nversion: 1\n---\n{body}",
    )


class FakeSource:
    """records-service's set: `answer` is what fetch returns, and `calls` counts the asks."""

    def __init__(self, answer):
        self.answer = answer
        self.calls = 0

    def fetch(self):
        self.calls += 1
        return self.answer


def index(tmp_path, source=None, embedder=None) -> tuple[HandbookIndex, FakeEmbedder]:
    embedder = embedder or FakeEmbedder()
    return HandbookIndex(get_settings(), embedder, tmp_path, source), embedder


def found(handbook: HandbookIndex, query: str = SLEEP) -> list[str]:
    return [hit.chunk.chunk_id for hit in handbook.search([query])]


# Replacing the set


def test_a_new_set_replaces_the_old_one(tmp_path):
    handbook, _ = index(tmp_path)
    handbook.replace([doc("a", SLEEP)])
    assert found(handbook) == ["a#1"]
    handbook.replace([doc("b", SLEEP)])
    assert found(handbook) == ["b#1"]


def test_a_set_that_is_too_big_keeps_the_old_index(tmp_path):
    handbook, _ = index(tmp_path)
    handbook.replace([doc("a", SLEEP)])
    too_many = [doc("b", *[f"{SLEEP} {n}" for n in range(401)])]
    with pytest.raises(HandbookError) as error:
        handbook.replace(too_many)
    assert str(error.value) == TOO_MANY_CHUNKS
    assert found(handbook) == ["a#1"]
    assert handbook.status()["generation"] == 1


def test_a_model_failure_keeps_the_old_index(tmp_path):
    handbook, embedder = index(tmp_path)
    handbook.replace([doc("a", SLEEP)])
    embedder.error = EmbeddingError("model down")
    with pytest.raises(EmbeddingError):
        handbook.replace([doc("b", WORK)])
    embedder.error = None
    assert found(handbook) == ["a#1"]
    assert handbook.status()["documents"] == 1


def test_a_set_is_checked_before_any_section_is_embedded(tmp_path):
    handbook, embedder = index(tmp_path)
    with pytest.raises(HandbookError):
        handbook.replace([doc("a", SLEEP, WORK), HandbookDocument(name="b.md", text="בלי סעיף")])
    assert embedder.calls == []


# The cache of section vectors


def test_unchanged_sections_are_not_embedded_again(tmp_path):
    handbook, embedder = index(tmp_path)
    handbook.replace([doc("a", SLEEP, WORK)])
    assert len(embedder.calls) == 2
    handbook.replace([doc("a", SLEEP, WORK), doc("b", "סעיף חדש")])
    assert len(embedder.calls) == 3  # only the new section


def test_a_section_that_left_the_set_is_embedded_again_when_it_comes_back(tmp_path):
    handbook, embedder = index(tmp_path)
    handbook.replace([doc("a", SLEEP), doc("b", WORK)])
    handbook.replace([doc("a", SLEEP)])
    before = len(embedder.calls)
    handbook.replace([doc("a", SLEEP), doc("b", WORK)])
    assert len(embedder.calls) == before + 1


# The first search after a start


def test_the_first_search_uses_records_set_after_a_restart(tmp_path):
    source = FakeSource([HandbookDocument(name="from-records.md", text="## " + SLEEP + "\nתוכן\n", title="מהמסד", version="3")])
    handbook, _ = index(tmp_path, source)
    assert found(handbook) == ["from-records#1"]
    assert handbook.status()["origin"] == "records"


def test_the_records_set_is_asked_once_per_start(tmp_path):
    source = FakeSource([HandbookDocument(name="a.md", text=f"## {SLEEP}\nתוכן\n", title="א", version="1")])
    handbook, _ = index(tmp_path, source)
    handbook.search([SLEEP])
    handbook.search([WORK])
    assert source.calls == 1


@pytest.mark.parametrize(
    "answer",
    [None, [], [HandbookDocument(name="a.md", text="בלי סעיף")]],
    ids=["unreachable or nothing stored", "empty", "a set that does not index"],
)
def test_the_first_search_falls_back_to_the_repo_folder(tmp_path, answer):
    (tmp_path / "repo.md").write_text(f"---\ndoc_id: repo\ntitle: מהתיקייה\nversion: 1\n---\n## {SLEEP}\nתוכן\n", encoding="utf-8")
    handbook, _ = index(tmp_path, FakeSource(answer))
    assert found(handbook) == ["repo#1"]
    assert handbook.status()["origin"] == "repo"


def test_a_first_search_that_fails_is_tried_again_on_the_next_search(tmp_path):
    (tmp_path / "repo.md").write_text(f"---\ndoc_id: repo\ntitle: מהתיקייה\nversion: 1\n---\n## {SLEEP}\nתוכן\n", encoding="utf-8")
    handbook, embedder = index(tmp_path)
    embedder.error = EmbeddingError("model down")
    with pytest.raises(EmbeddingError):
        handbook.search([SLEEP])
    embedder.error = None
    assert found(handbook) == ["repo#1"]


# Status


def test_status_has_counts_and_the_time_but_no_text(tmp_path):
    handbook, _ = index(tmp_path)
    assert handbook.status() == {
        "indexed": False,
        "documents": 0,
        "chunks": 0,
        "generation": 0,
        "built_at": None,
        "origin": None,
    }
    handbook.replace([doc("a", SLEEP, WORK)])
    status = handbook.status()
    assert (status["indexed"], status["documents"], status["chunks"]) == (True, 1, 2)
    assert (status["generation"], status["origin"]) == (1, "posted")
    assert status["built_at"].endswith("+00:00")
    assert SLEEP not in str(status)
    handbook.replace([doc("a", SLEEP)])
    assert handbook.status()["generation"] == 2


def test_identical_sections_are_embedded_once(tmp_path):
    handbook, embedder = index(tmp_path)
    handbook.replace([doc("a", SLEEP), doc("b", SLEEP)])  # the same text in two documents
    assert len(embedder.calls) == 1
    assert [hit.chunk.chunk_id for hit in handbook.search([SLEEP])] == ["a#1", "b#1"]


def test_a_search_that_waited_for_the_lock_uses_the_set_built_meanwhile(tmp_path):
    handbook, embedder = index(tmp_path)
    handbook.replace([doc("a", SLEEP)])
    calls = len(embedder.calls)
    assert handbook._build_first().origin == "posted"
    assert len(embedder.calls) == calls  # nothing was built again
