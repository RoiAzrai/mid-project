"""One contract for every VectorStore. A new implementation is added to STORES and must pass all of
it, both the store itself and the indexes built on it. Synthetic text only."""

import dataclasses
import json
import logging

import pytest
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

STORES = {"memory": InMemoryVectorStore}

HEADER = "---\ndoc_id: sample\ntitle: נוהל לדוגמה\nversion: 2.1\n---\n"


@pytest.fixture(params=list(STORES))
def store(request):
    return STORES[request.param]()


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


def test_a_stored_chunk_has_no_text_field(store):
    assert {f.name for f in dataclasses.fields(StoredChunk)} == {
        "note_id", "chunk_no", "text_sha256", "model_id", "chunker", "vector",
    }  # fmt: skip
    assert {f.name for f in dataclasses.fields(StoredSection)} == {
        "text_sha256", "model_id", "chunker", "vector",
    }  # fmt: skip


def test_the_factory_builds_the_memory_store_and_refuses_postgres_for_now(monkeypatch):
    assert isinstance(build_vector_store(get_settings()), InMemoryVectorStore)
    monkeypatch.setenv("RAG_STORE", "postgres")
    with pytest.raises(RuntimeError, match="not built yet"):
        build_vector_store(get_settings())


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
    with pytest.raises(RuntimeError):
        index.sync("P1", [note(2, f"{SLEEP} ב")])

    assert store.patient_chunks("P1") == before


def test_no_note_text_is_stored(store, tmp_path):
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
    assert "never-store" not in repr(store.patient_chunks("P1")) + repr(store.handbook_sections())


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

    (tmp_path / "sample.md").write_text(HEADER + f"## {SLEEP}\nתוכן\n", encoding="utf-8")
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
    with pytest.raises(RuntimeError):
        index.replace(
            [HandbookDocument(name="n.md", text="## חדש\nטקסט חדש\n", title="נ", version="1")]
        )

    assert store.handbook_sections() == before
    assert index.status()["generation"] == 1
