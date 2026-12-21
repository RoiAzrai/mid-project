"""One contract for every VectorStore. A new implementation is added to STORES and must pass all of
it, both the store itself and the indexes built on it. Synthetic text only."""

import dataclasses
import hashlib
import hmac
import json
import logging
import threading

import pytest
from conftest import TEST_HASH_KEY
from pg_support import POSTGRES_SKIP, temporary_database
from rag_fakes import SLEEP, WORK, FakeEmbedder, note

from config import get_settings
from handbook_loader import HandbookDocument
from rag_index import HandbookIndex, PatientRecordsIndex
from vector_store import (
    InMemoryVectorStore,
    StoredChunk,
    StoredSection,
    build_vector_store,
)

# A store is added here and must pass all of this file. The Postgres store needs TEST_DATABASE_URL
# (a server that can create a database, with pgvector); without it those tests are skipped.
STORES = ["memory", pytest.param("postgres", marks=POSTGRES_SKIP)]

HEADER = "---\ndoc_id: sample\ntitle: נוהל לדוגמה\nversion: 2.1\n---\n"


@pytest.fixture(params=STORES)
def store(request):
    if request.param == "memory":
        yield InMemoryVectorStore()
        return
    with temporary_database() as store:
        yield store


def chunk(note_id="n1", number=1, sha="a", model="m", chunker="c", vector=(1.0, 0.0)):
    return StoredChunk(note_id, number, sha, model, chunker, list(vector))


def records(store, embedder: FakeEmbedder | None = None) -> PatientRecordsIndex:
    return PatientRecordsIndex(get_settings(), embedder or FakeEmbedder(), store)


def handbook(tmp_path, store, embedder: FakeEmbedder, text=f"## {SLEEP}\nתוכן\n## {WORK}\nעוד\n"):
    (tmp_path / "sample.md").write_text(HEADER + text, encoding="utf-8")
    return HandbookIndex(get_settings(), embedder, tmp_path, store=store)


def found(index: PatientRecordsIndex, patient_id="P1", queries=(SLEEP,)) -> list[str]:
    return [hit.chunk.text for hit in index.search(patient_id, list(queries))]


# The store itself


def test_a_patient_with_nothing_stored_has_no_chunks_and_no_scores(store):
    assert store.patient_chunks("P1") == []
    assert store.score_patient_chunks("P1", [[1.0, 0.0]], ()) == []


def test_replace_makes_the_stored_chunks_exactly_the_new_ones(store):
    store.replace_patient_chunks("P1", [chunk("n1"), chunk("n2")])
    store.replace_patient_chunks("P1", [chunk("n2", 1, "b")])

    assert [(c.note_id, c.text_sha256) for c in store.patient_chunks("P1")] == [("n2", "b")]
    store.replace_patient_chunks("P1", [])
    assert store.patient_chunks("P1") == []


def test_one_patients_chunks_are_never_in_another_patients_scores(store):
    store.replace_patient_chunks("P1", [chunk("same", 1, "a")])
    store.replace_patient_chunks("P2", [chunk("same", 1, "a"), chunk("other", 1, "b")])

    assert [s.note_id for s in store.score_patient_chunks("P1", [[1.0, 0.0]], ())] == ["same"]
    assert len(store.score_patient_chunks("P2", [[1.0, 0.0]], ())) == 2
    assert store.score_patient_chunks("P3", [[1.0, 0.0]], ()) == []
    # Replacing one patient leaves the other as it was.
    store.replace_patient_chunks("P2", [])
    assert len(store.patient_chunks("P1")) == 1


def test_a_score_is_the_best_query_and_the_skipped_notes_are_left_out(store):
    store.replace_patient_chunks("P1", [chunk("n1", 1, "a", vector=(1, 0)), chunk("n2", 1, "b", vector=(0, 1))])

    scores = {s.note_id: s.score for s in store.score_patient_chunks("P1", [[1, 0], [0, 1]], ())}
    assert scores == {"n1": pytest.approx(1), "n2": pytest.approx(1)}
    [only] = store.score_patient_chunks("P1", [[1, 0]], skip={"n2"})
    assert (only.note_id, only.text_sha256, only.score) == ("n1", "a", pytest.approx(1))
    assert store.score_patient_chunks("P1", [], ()) == []


def test_the_handbook_collection_is_separate_from_the_patients(store):
    store.replace_patient_chunks("P1", [chunk()])
    store.replace_handbook_sections([StoredSection("h1", "m", "c", [1.0])])

    assert [s.text_sha256 for s in store.handbook_sections()] == ["h1"]
    assert len(store.patient_chunks("P1")) == 1
    store.replace_handbook_sections([])
    assert store.handbook_sections() == []


def test_a_stored_chunk_has_no_text_field():
    assert {f.name for f in dataclasses.fields(StoredChunk)} == {
        "note_id", "chunk_no", "text_sha256", "model_id", "chunker", "vector",
    }  # fmt: skip
    assert {f.name for f in dataclasses.fields(StoredSection)} == {
        "text_sha256", "model_id", "chunker", "vector",
    }  # fmt: skip


def test_the_factory_builds_the_memory_store_and_the_postgres_store(monkeypatch):
    from pg_vector_store import PgVectorStore

    assert isinstance(build_vector_store(get_settings()), InMemoryVectorStore)
    monkeypatch.setenv("RAG_STORE", "postgres")
    monkeypatch.setenv("DATABASE_URL", "postgresql://u:p@db/x")
    assert isinstance(build_vector_store(get_settings()), PgVectorStore)  # builds; connects later


# Named tests of the rules


def test_search_never_returns_another_patients_chunk(store):
    index = records(store)
    index.sync("P1", [note(1, f"{SLEEP} של הראשון")])
    # Identical text and the same note id for the second patient.
    index.sync("P2", [note(1, f"{SLEEP} של הראשון"), note(2, f"{SLEEP} של השני")])

    assert found(index, "P1") == [f"{SLEEP} של הראשון"]
    assert {hit.chunk.patient_id for hit in index.search("P1", [SLEEP])} == {"P1"}
    assert len(index.search("P2", [SLEEP])) == 2
    assert index.search("P3", [SLEEP]) == []
    # Even if the store held a vector for P1 that P1's notes do not have, it would not come back.
    store.replace_patient_chunks(
        "P1", [*store.patient_chunks("P1"), chunk(note(9).note_id, 1, "x", "m", "c", (1, 0, 0))]
    )
    assert found(index, "P1") == [f"{SLEEP} של הראשון"]


def test_a_stored_chunk_that_matches_no_chunk_of_the_current_notes_is_never_returned(store):
    index = records(store)
    index.sync("P1", [note(1, SLEEP)])
    current = store.patient_chunks("P1")[0]
    # Right key, but the vector was made from other text; and a note that is not in the request.
    store.replace_patient_chunks(
        "P1",
        [
            dataclasses.replace(current, text_sha256="not-the-hash"),
            dataclasses.replace(current, note_id=note(7).note_id),
        ],
    )

    assert found(index) == []


def test_a_deleted_note_leaves_no_entries(store):
    index = records(store)
    index.sync("P1", [note(1, f"{SLEEP} א"), note(2, f"{SLEEP} ב")])
    assert {c.note_id for c in store.patient_chunks("P1")} == {note(1).note_id, note(2).note_id}

    index.sync("P1", [note(2, f"{SLEEP} ב")])
    assert {c.note_id for c in store.patient_chunks("P1")} == {note(2).note_id}
    assert found(index) == [f"{SLEEP} ב"]

    index.sync("P1", [])
    assert store.patient_chunks("P1") == []
    assert found(index) == []


def test_a_note_that_is_no_longer_indexed_leaves_no_entries(store):
    index = records(store)
    index.sync("P1", [note(1, SLEEP, type="audio")])

    index.sync("P1", [note(1, SLEEP, type="audio", status="withdrawn")])

    assert store.patient_chunks("P1") == []


def test_changed_text_re_embeds_only_that_chunk(store, monkeypatch):
    monkeypatch.setenv("RAG_CHUNK_CHARS", "40")
    monkeypatch.setenv("RAG_CHUNK_OVERLAP_CHARS", "10")
    words = [f"w{number:03d}" for number in range(30)]
    embedder = FakeEmbedder()
    index = records(store, embedder)
    index.sync("P1", [note(text=" ".join(words))])
    chunks = len(embedder.calls)
    assert chunks > 2
    embedder.calls.clear()

    words[-1] = "z999"  # the same length, in the last chunk only
    index.sync("P1", [note(text=" ".join(words), updated_at="2026-12-02T07:00:00Z")])

    assert len(embedder.calls) == 1
    assert "z999" in embedder.calls[0]
    assert len(store.patient_chunks("P1")) == chunks


def test_text_added_at_the_start_shifts_the_chunk_numbers_and_reuses_the_chunks_by_hash(store, monkeypatch):
    monkeypatch.setenv("RAG_CHUNK_CHARS", "40")
    monkeypatch.setenv("RAG_CHUNK_OVERLAP_CHARS", "10")
    words = [f"w{number:03d}" for number in range(30)]
    embedder = FakeEmbedder()
    index = records(store, embedder)
    index.sync("P1", [note(text=" ".join(words))])
    before = {c.chunk_no: c.text_sha256 for c in store.patient_chunks("P1")}
    assert len(before) > 2
    embedder.calls.clear()

    # Six 4-letter words are exactly one chunk step, so every old chunk comes back one number later.
    prefix = [f"p{number:03d}" for number in range(6)]
    index.sync("P1", [note(text=" ".join(prefix + words), updated_at="2026-12-02T07:00:00Z")])

    after = {c.chunk_no: c.text_sha256 for c in store.patient_chunks("P1")}
    assert len(embedder.calls) == 1 and "p000" in embedder.calls[0]
    assert sorted(after) == list(range(1, len(before) + 2))
    assert {number + 1: digest for number, digest in before.items()}.items() <= after.items()


class _GatedEmbedder(FakeEmbedder):
    """Holds each embed call until released, and says when one is inside."""

    def __init__(self):
        super().__init__()
        self.inside = threading.Semaphore(0)
        self.release = threading.Event()

    def embed(self, text):
        self.inside.release()
        assert self.release.wait(timeout=10)
        return super().embed(text)


def _sync_in_thread(index, patient_id, number, errors):
    def run():
        try:
            index.sync(patient_id, [note(number, f"{SLEEP} {patient_id} {number}")])
        except BaseException as exc:  # the thread must report it, not die quietly
            errors.append(exc)

    thread = threading.Thread(target=run)
    thread.start()
    return thread


def test_two_syncs_of_one_patient_run_one_after_the_other_and_end_consistent(store):
    embedder = _GatedEmbedder()
    index = records(store, embedder)
    errors: list[BaseException] = []

    first = _sync_in_thread(index, "P1", 1, errors)
    assert embedder.inside.acquire(timeout=5)  # the first sync is inside its embedding
    second = _sync_in_thread(index, "P1", 2, errors)
    # The second must wait for the patient's lock: it does not reach the embedder.
    assert not embedder.inside.acquire(timeout=0.5)
    embedder.release.set()
    first.join(timeout=10)
    second.join(timeout=10)

    assert errors == []
    stored = {c.note_id for c in store.patient_chunks("P1")}
    assert stored == {r.note_id for r in index.notes("P1")} == {note(2).note_id}
    assert len(found(index)) == 1


def test_a_sync_of_another_patient_does_not_wait_for_it(store):
    embedder = _GatedEmbedder()
    index = records(store, embedder)
    errors: list[BaseException] = []

    first = _sync_in_thread(index, "P1", 1, errors)
    assert embedder.inside.acquire(timeout=5)
    second = _sync_in_thread(index, "P2", 1, errors)
    assert embedder.inside.acquire(timeout=5)  # P2 reached the embedder while P1 is still inside
    embedder.release.set()
    first.join(timeout=10)
    second.join(timeout=10)

    assert errors == []
    assert len(store.patient_chunks("P1")) == len(store.patient_chunks("P2")) == 1


def test_different_patients_have_different_locks(store):
    index = records(store)
    assert index._lock_of("P1") is index._lock_of("P1")
    assert index._lock_of("P1") is not index._lock_of("P2")


def test_a_note_with_the_same_text_is_not_embedded_again_even_if_it_was_touched(store):
    embedder = FakeEmbedder()
    index = records(store, embedder)
    index.sync("P1", [note()])
    embedder.calls.clear()

    index.sync("P1", [note(updated_at="2026-12-09T07:00:00Z")])

    assert embedder.calls == []


def test_a_model_id_change_re_embeds(store):
    embedder = FakeEmbedder()
    index = records(store, embedder)
    index.sync("P1", [note(1, f"{SLEEP} א"), note(2, f"{SLEEP} ב")])
    embedder.calls.clear()

    embedder.model_id = "fake.embedding-model-v2"
    index.sync("P1", [note(1, f"{SLEEP} א"), note(2, f"{SLEEP} ב")])

    assert embedder.calls == [f"{SLEEP} א", f"{SLEEP} ב"]
    assert {c.model_id for c in store.patient_chunks("P1")} == {"fake.embedding-model-v2"}
    assert len(store.patient_chunks("P1")) == 2  # the old entries are gone, not kept beside


def test_a_chunker_change_re_embeds(store, monkeypatch):
    embedder = FakeEmbedder()
    records(store, embedder).sync("P1", [note()])
    embedder.calls.clear()

    monkeypatch.setenv("RAG_CHUNK_OVERLAP_CHARS", "50")
    records(store, embedder).sync("P1", [note()])

    assert embedder.calls == [SLEEP]


def test_a_second_process_starts_from_the_store_and_embeds_nothing_to_sync(store):
    first = FakeEmbedder()
    records(store, first).sync("P1", [note()])
    second = FakeEmbedder()
    restarted = records(store, second)

    restarted.sync("P1", [note()])

    assert second.calls == []
    assert found(restarted) == [SLEEP]  # only the query is embedded
    assert second.calls == [SLEEP]


def test_a_failed_sync_leaves_the_store_as_it_was(store):
    embedder = FakeEmbedder()
    index = records(store, embedder)
    index.sync("P1", [note(1, f"{SLEEP} א")])
    before = store.patient_chunks("P1")

    embedder.error = RuntimeError("down")
    with pytest.raises(RuntimeError, match="down"):
        index.sync("P1", [note(2, f"{SLEEP} ב")])

    assert store.patient_chunks("P1") == before


def test_no_note_text_is_stored(store, tmp_path):
    # This reads the store only through the protocol's dataclasses, which have no text field, so it
    # cannot see a column the store keeps on the side. The raw rows of Postgres are read in
    # test_pg_vector_store.py.
    secret = f"{SLEEP} synthetic-note-text-never-store"
    homework = "synthetic-homework-never-store"
    embedder = FakeEmbedder()
    records(store, embedder).sync("P1", [note(1, secret, homework=homework)])
    handbook(tmp_path, store, embedder, f"## {SLEEP}\nsynthetic-handbook-never-store\n").search([SLEEP])

    everything = json.dumps(
        [dataclasses.asdict(c) for c in store.patient_chunks("P1")]
        + [dataclasses.asdict(s) for s in store.handbook_sections()],
        ensure_ascii=False,
    )

    assert everything.count("never-store") == 0
    assert SLEEP not in everything


def test_no_log_line_contains_text(store, tmp_path, caplog):
    caplog.set_level(logging.DEBUG)
    embedder = FakeEmbedder()
    index = records(store, embedder)

    index.sync("P1", [note(1, f"{SLEEP} synthetic-note-never-log", homework="synthetic-homework-never-log")])
    index.search("P1", [SLEEP])
    index.sync("P1", [])
    handbook(tmp_path, store, embedder, f"## {SLEEP}\nsynthetic-handbook-never-log\n").search([SLEEP])

    assert "never-log" not in caplog.text
    assert SLEEP not in caplog.text


# The handbook on the store


def test_the_handbook_after_a_restart_embeds_only_the_query(store, tmp_path):
    first = FakeEmbedder()
    handbook(tmp_path, store, first).search([SLEEP])
    assert len(store.handbook_sections()) == 2
    second = FakeEmbedder()

    [hit] = handbook(tmp_path, store, second).search([SLEEP])

    assert hit.chunk.section == SLEEP
    assert second.calls == [SLEEP]


def test_a_handbook_model_id_change_re_embeds_every_section(store, tmp_path):
    embedder = FakeEmbedder()
    handbook(tmp_path, store, embedder).search([SLEEP])
    embedder.calls.clear()

    embedder.model_id = "fake.embedding-model-v2"
    handbook(tmp_path, store, embedder).search([SLEEP])

    assert embedder.calls == [f"{SLEEP}\nתוכן", f"{WORK}\nעוד", SLEEP]
    assert {s.model_id for s in store.handbook_sections()} == {"fake.embedding-model-v2"}


def test_a_handbook_set_that_drops_a_section_drops_its_vector(store, tmp_path):
    embedder = FakeEmbedder()
    index = handbook(tmp_path, store, embedder)
    index.search([SLEEP])

    index.replace(
        [
            HandbookDocument(
                name="sample.md", text=HEADER + f"## {SLEEP}\nתוכן\n", title="נוהל", version="2.2"
            )
        ]
    )

    assert len(store.handbook_sections()) == 1


def test_a_handbook_set_that_fails_leaves_the_store_and_the_index(store, tmp_path):
    embedder = FakeEmbedder()
    index = handbook(tmp_path, store, embedder)
    index.search([SLEEP])
    before = store.handbook_sections()

    embedder.error = RuntimeError("down")
    with pytest.raises(RuntimeError, match="down"):
        index.replace(
            [HandbookDocument(name="n.md", text="## חדש\nטקסט חדש\n", title="נ", version="1")]
        )

    assert store.handbook_sections() == before
    assert index.status()["generation"] == 1


# The match key: text hash, model id, chunker and the dimension of the vector (decision 54)


def test_a_vector_of_another_dimension_never_scores(store):
    store.replace_patient_chunks("P1", [chunk("n1", vector=(1, 0, 0)), chunk("n2", vector=(1, 0))])

    assert [s.note_id for s in store.score_patient_chunks("P1", [[1, 0]], ())] == ["n2"]
    assert [s.note_id for s in store.score_patient_chunks("P1", [[1, 0, 0]], ())] == ["n1"]
    assert store.score_patient_chunks("P1", [[1, 0, 0, 0]], ()) == []
    # Two queries of two sizes: each chunk is scored by the query of its own size.
    scores = {s.note_id: s.score for s in store.score_patient_chunks("P1", [[1, 0], [0, 1, 0]], ())}
    assert scores == {"n1": pytest.approx(0), "n2": pytest.approx(1)}


def test_a_zero_vector_scores_zero(store):
    store.replace_patient_chunks("P1", [chunk("n1", vector=(0, 0))])

    assert [s.score for s in store.score_patient_chunks("P1", [[1, 0]], ())] == [0.0]


def test_a_stored_vector_of_another_dimension_is_embedded_again(store):
    embedder = FakeEmbedder()
    index = records(store, embedder)
    index.sync("P1", [note()])
    [current] = store.patient_chunks("P1")
    # The same text, model and chunker, but a vector of 2 numbers where the settings say 3.
    store.replace_patient_chunks("P1", [dataclasses.replace(current, vector=[1.0, 0.0])])
    embedder.calls.clear()

    index.sync("P1", [note()])

    assert embedder.calls == [SLEEP]
    assert [len(c.vector) for c in store.patient_chunks("P1")] == [3]


def test_a_stored_handbook_vector_of_another_dimension_is_embedded_again(store, tmp_path):
    embedder = FakeEmbedder()
    handbook(tmp_path, store, embedder).search([SLEEP])
    store.replace_handbook_sections([dataclasses.replace(s, vector=[1.0]) for s in store.handbook_sections()])
    embedder.calls.clear()

    handbook(tmp_path, store, embedder).search([SLEEP])

    assert embedder.calls == [f"{SLEEP}\nתוכן", f"{WORK}\nעוד", SLEEP]
    assert {len(s.vector) for s in store.handbook_sections()} == {3}


# The chunk hash is an HMAC with a key, not a bare sha256 (decision 52(h)(i))


def test_the_stored_hash_is_an_hmac_with_the_key_and_not_a_bare_sha256(store, tmp_path):
    text = f"{SLEEP} synthetic-text"
    records(store).sync("P1", [note(1, text)])
    handbook(tmp_path, store, FakeEmbedder(), f"## {SLEEP}\nsynthetic-section\n").search([SLEEP])

    def mac(message, key=TEST_HASH_KEY):
        return hmac.new(key.encode(), message.encode(), hashlib.sha256).hexdigest()

    [stored] = store.patient_chunks("P1")
    assert stored.text_sha256 == mac(f"patient\0P1\0{text}")
    assert stored.text_sha256 != hashlib.sha256(text.encode()).hexdigest()
    assert mac(f"patient\0P1\0{text}", "another-key-0123456789abcdef-012345") != stored.text_sha256
    section = f"{SLEEP}\nsynthetic-section"
    assert section not in {s.text_sha256 for s in store.handbook_sections()}
    assert mac(f"handbook\0{section}") in {s.text_sha256 for s in store.handbook_sections()}


def test_two_patients_with_the_same_chunk_text_get_different_hashes(store):
    records(store).sync("P1", [note(1, f"{SLEEP} same text")])
    records(store).sync("P2", [note(1, f"{SLEEP} same text")])

    [first], [second] = store.patient_chunks("P1"), store.patient_chunks("P2")
    assert first.text_sha256 != second.text_sha256


def test_a_handbook_section_and_a_patient_chunk_with_the_same_text_get_different_hashes(store, tmp_path):
    records(store).sync("P1", [note(1, f"{SLEEP}\nsame")])
    handbook(tmp_path, store, FakeEmbedder(), f"## {SLEEP}\nsame\n").search([SLEEP])

    [chunk_row] = store.patient_chunks("P1")
    [section_row] = store.handbook_sections()
    assert chunk_row.text_sha256 != section_row.text_sha256


def test_chunks_with_equal_scores_come_back_in_the_same_order_on_every_store(store):
    # Stored out of order on purpose, all the same vector: a tie.
    store.replace_patient_chunks(
        "P1", [chunk("n2", 1, "d"), chunk("n1", 2, "b"), chunk("n1", 1, "a"), chunk("n3", 1, "e")]
    )

    order = [(s.note_id, s.chunk_no) for s in store.score_patient_chunks("P1", [[1.0, 0.0]], ())]

    assert order == [("n1", 1), ("n1", 2), ("n2", 1), ("n3", 1)]


def test_a_different_key_does_not_reuse_the_stored_vectors(store, monkeypatch):
    embedder = FakeEmbedder()
    records(store, embedder).sync("P1", [note()])
    embedder.calls.clear()

    monkeypatch.setenv("RAG_HASH_KEY", "a-rotated-key-0123456789abcdef-0123456")
    records(store, embedder).sync("P1", [note()])

    assert embedder.calls == [SLEEP]
    assert len(store.patient_chunks("P1")) == 1


def test_without_a_key_the_memory_store_still_works_with_a_key_made_for_the_process(store, monkeypatch):
    monkeypatch.delenv("RAG_HASH_KEY")
    embedder = FakeEmbedder()
    index = records(store, embedder)
    index.sync("P1", [note()])
    embedder.calls.clear()

    index.sync("P1", [note()])
    records(store, embedder).sync("P1", [note()])

    assert embedder.calls == []
    assert found(index) == [SLEEP]


def test_the_postgres_tests_are_not_skipped_in_ci():
    # GitHub Actions sets CI=true, and the workflow sets TEST_DATABASE_URL for this project.
    import os

    assert not os.environ.get("CI") or os.environ.get("TEST_DATABASE_URL")
