"""What only Postgres can show: the raw rows, the migration, the queries. Needs TEST_DATABASE_URL."""

import hashlib
import json
import threading
import time
from pathlib import Path

import psycopg
import pytest
from pg_support import POSTGRES_SKIP, temporary_database
from rag_fakes import SLEEP, WORK, FakeEmbedder, note

from config import get_settings
from pg_vector_store import HANDBOOK_LOCK, PATIENT_LOCK_NAMESPACE, PgVectorStore
from rag_index import HandbookIndex, PatientRecordsIndex
from vector_store import StoredChunk, StoredSection, VectorStoreError

pytestmark = POSTGRES_SKIP


@pytest.fixture
def pg():
    with temporary_database() as store:
        yield store


def rows(pg, query, *params):
    with psycopg.connect(pg.database_url_for_tests) as conn:
        return conn.execute(query, params).fetchall()


def test_no_note_text_is_in_the_raw_rows(pg, tmp_path):
    secret, homework = f"{SLEEP} synthetic-note-text-never-store", "synthetic-homework-never-store"
    embedder = FakeEmbedder()
    patients = PatientRecordsIndex(get_settings(), embedder, pg)
    patients.sync("P1", [note(1, secret, homework=homework)])
    (tmp_path / "s.md").write_text(
        f"---\ndoc_id: s\ntitle: נוהל\nversion: 1\n---\n## {SLEEP}\nsynthetic-handbook-never-store\n", encoding="utf-8"
    )
    handbook = HandbookIndex(get_settings(), embedder, tmp_path, store=pg)
    handbook.search([SLEEP])

    # Every table of the database, every column, as text: nothing of the notes or the handbook.
    tables = [r[0] for r in rows(pg, "SELECT tablename FROM pg_tables WHERE schemaname = 'public'")]
    assert sorted(tables) == ["handbook_sections", "patient_chunks"]
    dump = json.dumps([rows(pg, f"SELECT row_to_json(t)::text FROM {name} t") for name in tables], ensure_ascii=False)
    assert "P1" in dump and "never-store" not in dump
    assert SLEEP not in dump and "נוהל" not in dump
    # Nor a bare hash of what is really embedded: the chunk text as the index builds it (the note text
    # and the homework together), and the section text as the handbook index builds it.
    chunk_texts = [c.text for c, _ in patients._index("P1", note(1, secret, homework=homework)).chunks.values()]
    assert any("never-store" in t and "homework" in t for t in chunk_texts)  # it does include the homework
    section_texts = [f"{c.section}\n{c.text}" for c, _ in handbook._built.chunks]
    assert chunk_texts and section_texts
    for text in [*chunk_texts, *section_texts, secret, homework]:
        assert hashlib.sha256(text.encode()).hexdigest() not in dump


def test_the_tables_have_only_ids_hashes_model_and_vector_columns(pg):
    columns = {
        (table, column)
        for table, column in rows(
            pg, "SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = 'public'"
        )
    }
    common = {"text_hmac", "chunker", "model_id", "dimension", "embedding"}
    assert columns == {("patient_chunks", c) for c in {"patient_id", "note_id", "chunk_no", *common}} | {
        ("handbook_sections", c) for c in common
    }


def test_migrate_can_run_again_and_keeps_the_rows(pg):
    pg.replace_patient_chunks("P1", [StoredChunk("n1", 1, "h", "m", "c", [1.0, 0.0])])

    pg.migrate()
    pg.migrate()

    assert [c.note_id for c in pg.patient_chunks("P1")] == ["n1"]


def test_the_migration_file_only_adds():
    text = (Path(__file__).parent.parent / "migrations" / "001_rag_vectors.sql").read_text().upper()
    for forbidden in ("DROP ", "ALTER ", "TRUNCATE", "DELETE ", "UPDATE "):
        assert forbidden not in text
    assert "CREATE EXTENSION IF NOT EXISTS VECTOR" in text
    assert text.count("CREATE TABLE") == text.count("CREATE TABLE IF NOT EXISTS") == 2


def test_the_dimension_column_is_the_length_of_the_stored_vector(pg):
    pg.replace_patient_chunks("P1", [StoredChunk("n1", 1, "h", "m", "c", [1.0, 0.0, 0.5])])
    pg.replace_handbook_sections([StoredSection("h", "m", "c", [1.0, 0.0])])

    assert rows(pg, "SELECT dimension FROM patient_chunks") == [(3,)]
    assert rows(pg, "SELECT dimension FROM handbook_sections") == [(2,)]
    with psycopg.connect(pg.database_url_for_tests) as conn, pytest.raises(psycopg.errors.CheckViolation):
        conn.execute("UPDATE patient_chunks SET dimension = 5")


def test_a_hostile_id_is_data_and_never_sql(pg):
    nasty = "P1'; DROP TABLE patient_chunks; --"
    pg.replace_patient_chunks(nasty, [StoredChunk("n'1", 1, "h", "m", "c", [1.0, 0.0])])

    assert [c.note_id for c in pg.patient_chunks(nasty)] == ["n'1"]
    assert [s.note_id for s in pg.score_patient_chunks(nasty, [[1.0, 0.0]], skip=["x'; --"])] == ["n'1"]
    assert pg.patient_chunks("P1") == []
    assert rows(pg, "SELECT count(*) FROM patient_chunks") == [(1,)]


def test_scores_are_the_cosine_similarity_with_the_threshold_left_to_the_caller(pg):
    pg.replace_patient_chunks(
        "P1",
        [StoredChunk("a", 1, "h1", "m", "c", [1.0, 0.0]), StoredChunk("b", 1, "h2", "m", "c", [1.0, 1.0])],
    )

    scores = {s.note_id: s.score for s in pg.score_patient_chunks("P1", [[1.0, 0.0]], ())}

    assert scores == {"a": pytest.approx(1.0), "b": pytest.approx(0.7071, abs=1e-3)}


def test_a_failed_replace_leaves_the_old_chunks(pg):
    pg.replace_patient_chunks("P1", [StoredChunk("n1", 1, "h", "m", "c", [1.0, 0.0])])

    bad = [StoredChunk("n2", 1, "h", "m", "c", [1.0, 0.0]), StoredChunk("n2", 1, "h", "m", "c", [0.0, 1.0])]
    with pytest.raises(VectorStoreError, match="^vector database: request failed$"):  # the unique violation,
        pg.replace_patient_chunks("P1", bad)  # the same key twice; not "cannot connect"

    assert [c.note_id for c in pg.patient_chunks("P1")] == ["n1"]


def test_the_connection_carries_the_configured_statement_timeout(pg):
    store = PgVectorStore(pg.database_url_for_tests, 5, 12345)

    with store._connect() as conn:
        assert conn.execute("SHOW statement_timeout").fetchone() == ("12345ms",)


def test_a_slow_statement_is_cancelled_by_the_statement_timeout(pg):
    store = PgVectorStore(pg.database_url_for_tests, 5, 200)

    with pytest.raises(psycopg.errors.QueryCanceled), store._connect() as conn:
        conn.execute("SELECT pg_sleep(30)")


def _waiting_locks(pg) -> int:
    return rows(
        pg,
        "SELECT count(*) FROM pg_locks WHERE locktype = 'advisory' AND NOT granted "
        "AND database = (SELECT oid FROM pg_database WHERE datname = current_database())",
    )[0][0]


def _run_while_lock_is_held(pg, hold_sql, hold_params, action):
    """Holds an advisory lock on another connection, starts `action` in a thread, waits until the
    database itself reports that the thread waits for the lock (no sleeps decide this), then checks
    it has not finished, releases, and checks that it finishes."""
    done = threading.Event()
    errors = []

    def run():
        try:
            action()
        except Exception as error:  # noqa: BLE001 - handed to the test thread
            errors.append(error)
        finally:
            done.set()

    with psycopg.connect(pg.database_url_for_tests) as holder:
        holder.execute(hold_sql, hold_params)
        thread = threading.Thread(target=run)
        thread.start()
        deadline = time.monotonic() + 20
        while _waiting_locks(pg) == 0 and not done.is_set() and time.monotonic() < deadline:
            time.sleep(0.01)  # a poll for a condition, not a timing assertion
        assert _waiting_locks(pg) == 1 and not done.is_set()
        holder.rollback()  # the transaction-level lock goes
    thread.join(20)
    assert done.is_set() and errors == []


def test_replace_patient_chunks_waits_for_the_lock_of_the_same_patient(pg):
    pg.replace_patient_chunks("P1", [StoredChunk("old", 1, "h", "m", "c", [1.0, 0.0])])

    _run_while_lock_is_held(
        pg,
        "SELECT pg_advisory_xact_lock(%s, hashtext(%s))",
        (PATIENT_LOCK_NAMESPACE, "P1"),
        lambda: pg.replace_patient_chunks("P1", [StoredChunk("new", 1, "h", "m", "c", [1.0, 0.0])]),
    )

    assert [c.note_id for c in pg.patient_chunks("P1")] == ["new"]


def test_replace_patient_chunks_does_not_wait_for_another_patient(pg):
    with psycopg.connect(pg.database_url_for_tests) as holder:
        holder.execute("SELECT pg_advisory_xact_lock(%s, hashtext(%s))", (PATIENT_LOCK_NAMESPACE, "P1"))
        pg.replace_patient_chunks("P2", [StoredChunk("n", 1, "h", "m", "c", [1.0, 0.0])])  # returns at once

    assert [c.note_id for c in pg.patient_chunks("P2")] == ["n"]


def test_replace_handbook_sections_waits_for_the_handbook_lock(pg):
    pg.replace_handbook_sections([StoredSection("old", "m", "c", [1.0, 0.0])])

    _run_while_lock_is_held(
        pg,
        "SELECT pg_advisory_xact_lock(%s)",
        (HANDBOOK_LOCK,),
        lambda: pg.replace_handbook_sections([StoredSection("new", "m", "c", [1.0, 0.0])]),
    )

    assert [s.text_sha256 for s in pg.handbook_sections()] == ["new"]


def test_a_restart_on_postgres_embeds_only_the_query(pg, tmp_path):
    first = FakeEmbedder()
    PatientRecordsIndex(get_settings(), first, pg).sync("P1", [note(1, f"{SLEEP} א"), note(2, f"{WORK} ב")])
    second = FakeEmbedder()

    PatientRecordsIndex(get_settings(), second, pg).sync("P1", [note(1, f"{SLEEP} א"), note(2, f"{WORK} ב")])

    assert second.calls == []
