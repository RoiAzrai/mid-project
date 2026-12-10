import logging

import pytest
from rag_fakes import SLEEP, WORK, FakeEmbedder, note

from config import get_settings
from rag_index import HandbookIndex, PatientRecordsIndex

HEADER = "---\ndoc_id: sample\ntitle: נוהל לדוגמה\nversion: 2.1\n---\n"


def records(embedder: FakeEmbedder | None = None) -> PatientRecordsIndex:
    return PatientRecordsIndex(get_settings(), embedder or FakeEmbedder())


def found(index: PatientRecordsIndex, patient_id: str = "P1", queries=(SLEEP,)) -> list[str]:
    return [hit.chunk.text for hit in index.search(patient_id, list(queries))]


def handbook(tmp_path, text: str, embedder: FakeEmbedder) -> HandbookIndex:
    (tmp_path / "sample.md").write_text(HEADER + text, encoding="utf-8")
    return HandbookIndex(get_settings(), embedder, tmp_path)


# Patient filter


def test_search_never_returns_another_patients_chunks():
    index = records()
    index.sync("P1", [note(1, f"{SLEEP} של הראשון")])
    # The same note id, and a better match than anything P1 has for this query.
    index.sync("P2", [note(1, f"{WORK} של השני"), note(2, f"{SLEEP} של השני")])

    assert found(index, "P1", [SLEEP, WORK]) == [f"{SLEEP} של הראשון"]
    assert found(index, "P1", [WORK]) == []
    assert {hit.chunk.patient_id for hit in index.search("P2", [SLEEP, WORK])} == {"P2"}


@pytest.mark.parametrize("patient_id", ["", "P", "P11", "p1", "*"])
def test_search_for_a_patient_that_was_not_synced_returns_nothing(patient_id):
    embedder = FakeEmbedder()
    index = records(embedder)
    index.sync("P1", [note()])
    embedder.calls.clear()

    assert index.search(patient_id, [SLEEP]) == []
    assert embedder.calls == []  # nothing to compare with, so nothing to pay for


def test_syncing_one_patient_leaves_the_others():
    index = records()
    index.sync("P1", [note()])
    index.sync("P2", [])

    assert found(index) == [SLEEP]


# Sync


@pytest.mark.parametrize(
    "fields",
    [
        {"type": "audio", "status": "draft"},
        {"type": "audio", "status": "uploaded"},
        {"type": "audio", "status": "transcribing"},
        {"type": "audio", "status": "summarizing"},
        {"type": "audio", "status": "failed"},
        {"type": "audio", "status": "withdrawn"},
        {"type": "written", "status": "draft"},
        {"type": "pdf", "status": "uploaded"},
        {"type": "pdf", "status": "approved"},
    ],
)
def test_unapproved_draft_is_not_indexed(fields):
    embedder = FakeEmbedder()
    index = records(embedder)

    index.sync("P1", [note(**fields)])

    assert embedder.calls == []
    assert found(index) == []


@pytest.mark.parametrize("note_type", ["written", "audio"])
def test_an_approved_note_is_indexed_with_its_homework(note_type):
    index = records()
    index.sync("P1", [note(7, "הסיכום על שינה", type=note_type, homework="לרשום יומן")])

    [hit] = index.search("P1", [SLEEP])

    assert hit.chunk.text == "הסיכום על שינה\n\nמשימות בית:\nלרשום יומן"
    assert hit.chunk.note_id == f"20261201T070000000000Z-{7:016x}"
    assert hit.chunk.chunk_id == f"{hit.chunk.note_id}#1"
    assert hit.chunk.created_at == "2026-12-01T07:00:00Z"
    assert hit.score == pytest.approx(1)


@pytest.mark.parametrize("text", [None, "", "  \n "])
def test_a_note_without_text_is_not_embedded(text):
    embedder = FakeEmbedder()
    records(embedder).sync("P1", [note(text=text)])

    assert embedder.calls == []


def test_note_gone_from_records_leaves_the_index():
    index = records()
    index.sync("P1", [note(1, f"{SLEEP} א"), note(2, f"{SLEEP} ב")])

    index.sync("P1", [note(2, f"{SLEEP} ב")])

    assert found(index) == [f"{SLEEP} ב"]


def test_note_that_is_no_longer_approved_leaves_the_index():
    index = records()
    index.sync("P1", [note(type="audio")])

    index.sync("P1", [note(type="audio", status="draft", updated_at="2026-12-02T07:00:00Z")])

    assert found(index) == []


def test_unchanged_note_is_not_reembedded():
    embedder = FakeEmbedder()
    index = records(embedder)
    index.sync("P1", [note()])
    embedder.calls.clear()

    index.sync("P1", [note()])

    assert embedder.calls == []
    assert found(index) == [SLEEP]


def test_only_new_or_changed_notes_are_embedded():
    embedder = FakeEmbedder()
    index = records(embedder)
    index.sync("P1", [note(1, "ישן"), note(2, "קבוע")])
    embedder.calls.clear()

    changed = note(1, "חדש", updated_at="2026-12-02T07:00:00Z")
    index.sync("P1", [changed, note(2, "קבוע"), note(3, "נוסף")])

    assert embedder.calls == ["חדש", "נוסף"]


def test_a_failed_sync_leaves_the_index_as_it_was():
    embedder = FakeEmbedder()
    index = records(embedder)
    index.sync("P1", [note()])

    embedder.error = RuntimeError("down")
    with pytest.raises(RuntimeError):
        index.sync("P1", [note(), note(2, "נוסף")])
    embedder.error = None

    assert found(index) == [SLEEP]


# Chunking


def test_a_long_note_is_split_into_overlapping_chunks_of_whole_words(monkeypatch):
    monkeypatch.setenv("RAG_CHUNK_CHARS", "40")
    monkeypatch.setenv("RAG_CHUNK_OVERLAP_CHARS", "10")
    words = [f"w{number:03d}" for number in range(30)]
    embedder = FakeEmbedder()

    records(embedder).sync("P1", [note(text=" ".join(words))])

    chunks = [chunk.split() for chunk in embedder.calls]
    assert len(chunks) > 1
    assert all(len(chunk) <= 40 for chunk in embedder.calls)
    assert all(set(chunk) <= set(words) for chunk in chunks)  # no word or number is cut
    assert sorted(set().union(*chunks)) == words  # nothing is lost
    assert all(set(a) & set(b) for a, b in zip(chunks, chunks[1:]))


def test_text_without_spaces_is_still_split(monkeypatch):
    monkeypatch.setenv("RAG_CHUNK_CHARS", "10")
    monkeypatch.setenv("RAG_CHUNK_OVERLAP_CHARS", "3")
    embedder = FakeEmbedder()

    records(embedder).sync("P1", [note(text="abcdefghijklmnopqrstu")])

    assert embedder.calls == ["abcdefghij", "hijklmnopq", "opqrstu"]


# Threshold and top K


@pytest.mark.parametrize("threshold,count", [("0.59", 1), ("0.6", 1), ("0.61", 0)])
def test_a_chunk_below_the_threshold_is_not_returned(monkeypatch, threshold, count):
    monkeypatch.setenv("RAG_MIN_SIMILARITY", threshold)
    index = records(FakeEmbedder({"query": [1, 0], "note": [3, 4]}))  # similarity 0.6
    index.sync("P1", [note(text="note")])

    assert len(index.search("P1", ["query"])) == count


def test_a_zero_vector_matches_nothing(monkeypatch):
    monkeypatch.setenv("RAG_MIN_SIMILARITY", "0.01")
    index = records(FakeEmbedder({"query": [1, 0], "note": [0, 0]}))
    index.sync("P1", [note(text="note")])

    assert index.search("P1", ["query"]) == []


def test_records_search_ranks_every_chunk_by_its_best_query_with_no_cap(monkeypatch):
    # The brief's size budget, not a count, decides how many of them it takes.
    monkeypatch.setenv("RAG_RECORDS_TOP_K", "2")
    vectors = {"q-sleep": [1, 0], "q-work": [0, 1], "best": [1, 0], "second": [1, 9], "third": [1, 1]}
    index = records(FakeEmbedder(vectors))
    index.sync("P1", [note(1, "third"), note(2, "best"), note(3, "second")])

    hits = index.search("P1", ["q-sleep", "q-work"])

    assert [hit.chunk.text for hit in hits] == ["best", "second", "third"]
    assert hits[0].score > hits[1].score > hits[2].score


def test_records_search_can_skip_notes():
    index = records()
    index.sync("P1", [note(1, f"{SLEEP} א"), note(2, f"{SLEEP} ב")])

    hits = index.search("P1", [SLEEP], skip={note(2).note_id})

    assert [hit.chunk.text for hit in hits] == [f"{SLEEP} א"]


# Whole notes


def test_notes_are_every_indexed_note_whole_oldest_first():
    index = records()
    index.sync(
        "P1",
        [
            note(1, "שלישית", created_at="2026-12-03T07:00:00Z"),
            note(2, "ראשונה", homework="יומן", created_at="2026-11-01T07:00:00+00:00"),
            note(3, "טיוטה", status="draft", created_at="2026-12-04T07:00:00Z"),
            note(4, "מתקציר", from_brief=True, created_at="2026-12-05T07:00:00Z"),
            note(5, None, created_at="2026-12-06T07:00:00Z"),
            note(6, "שנייה", created_at="2026-12-01T21:00:00.000000+00:00"),
        ],
    )

    notes = index.notes("P1")

    assert [n.text for n in notes] == ["ראשונה\n\nמשימות בית:\nיומן", "שנייה", "שלישית"]
    assert [n.note_id for n in notes] == [note(n).note_id for n in (2, 6, 1)]
    assert notes[0].created_at == "2026-11-01T07:00:00+00:00"
    assert index.notes("P2") == []


def test_notes_of_the_same_time_are_in_note_id_order():
    index = records()
    index.sync("P1", [note(2, "ב"), note(1, "א")])

    assert [n.text for n in index.notes("P1")] == ["א", "ב"]


def test_a_whole_note_never_shows_its_text_in_repr():
    index = records()
    index.sync("P1", [note(text="synthetic-never-log")])

    assert "never-log" not in repr(index.notes("P1"))


def test_no_queries_find_nothing():
    index = records()
    index.sync("P1", [note()])

    assert index.search("P1", []) == []


# Handbook


def test_handbook_below_threshold_is_not_shown(tmp_path):
    index = handbook(tmp_path, f"## {WORK}\nתוכן\n", FakeEmbedder())

    assert index.search([SLEEP]) == []


def test_handbook_search_returns_the_section_with_its_header(tmp_path):
    index = handbook(tmp_path, f"## {SLEEP}\nתוכן\n## אחר\n{WORK}\n", FakeEmbedder())

    [hit] = index.search([SLEEP])

    assert (hit.chunk.chunk_id, hit.chunk.doc_id, hit.chunk.title) == ("sample#1", "sample", "נוהל לדוגמה")
    assert (hit.chunk.section, hit.chunk.version, hit.chunk.text) == (SLEEP, "2.1", "תוכן")


def test_handbook_is_embedded_on_first_use_only(tmp_path):
    embedder = FakeEmbedder()
    index = handbook(tmp_path, "## ראשון\nתוכן\n## שני\nעוד\n", embedder)
    assert embedder.calls == []

    index.search([SLEEP])
    index.search([SLEEP])

    assert embedder.calls == ["ראשון\nתוכן", "שני\nעוד", SLEEP, SLEEP]


def test_handbook_embedding_that_failed_is_tried_again(tmp_path):
    embedder = FakeEmbedder()
    index = handbook(tmp_path, f"## {SLEEP}\nתוכן\n", embedder)

    embedder.error = RuntimeError("down")
    with pytest.raises(RuntimeError):
        index.search([SLEEP])
    embedder.error = None

    assert len(index.search([SLEEP])) == 1


def test_handbook_top_k(tmp_path, monkeypatch):
    monkeypatch.setenv("RAG_HANDBOOK_TOP_K", "2")
    sections = "".join(f"## {SLEEP} {number}\nתוכן\n" for number in range(4))

    assert len(handbook(tmp_path, sections, FakeEmbedder()).search([SLEEP])) == 2


def test_the_shipped_handbook_is_the_default():
    embedder = FakeEmbedder()
    HandbookIndex(get_settings(), embedder).search([SLEEP])

    assert len(embedder.calls) > 5


# Logging


def test_index_never_logs_or_shows_note_content(caplog):
    caplog.set_level(logging.DEBUG)
    secret = f"{SLEEP} synthetic-note-text-never-log"
    index = records()
    index.sync("P1", [note(text=secret)])

    hits = index.search("P1", [SLEEP])

    assert "never-log" not in caplog.text
    assert "never-log" not in repr(hits)


# Named: a summary saved from a brief is AI text, so it is never a source of the next brief.
def test_a_note_saved_from_a_brief_is_never_indexed():
    embedder = FakeEmbedder()
    index = records(embedder)
    index.sync("P1", [note(1, SLEEP, from_brief=True, homework=SLEEP)])

    assert found(index) == []
    assert SLEEP not in " ".join(embedder.calls[:-1])  # only the query was embedded


def test_a_note_saved_from_a_brief_stays_out_after_an_edit():
    index = records()
    index.sync("P1", [note(1, SLEEP, from_brief=True), note(2, WORK)])
    edited = note(1, f"{SLEEP} ערוך", from_brief=True, updated_at="2026-12-02T07:00:00Z")
    index.sync("P1", [edited, note(2, WORK)])

    assert found(index, queries=(SLEEP, WORK)) == [WORK]
    assert [n.text for n in index.notes("P1")] == [WORK]
