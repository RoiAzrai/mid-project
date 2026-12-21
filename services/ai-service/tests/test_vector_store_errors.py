"""Stage C: a failing Postgres store raises one fixed VectorStoreError and nothing else. No database
needed: psycopg.connect is replaced. Made-up secrets only."""

import logging
import traceback

import psycopg
import pytest

import pg_vector_store
from pg_vector_store import PgVectorStore
from vector_store import StoredChunk, StoredSection, VectorStoreError

PASSWORD = "made-up-pw-7731"
DSN = f"postgresql://someone:{PASSWORD}@db.invalid/none"
ROW_DETAIL = "Key (patient_id, note_id)=(P-SECRET, N-SECRET) NOTE-TEXT-SECRET"
CHUNK = StoredChunk("N1", 0, "h", "m", "c", [0.1, 0.2, 0.3])
SECTION = StoredSection("h", "m", "c", [0.1, 0.2, 0.3])

METHODS = {
    "migrate": lambda s: s.migrate(),
    "ping": lambda s: s.ping(),
    "patient_chunks": lambda s: s.patient_chunks("P1"),
    "replace_patient_chunks": lambda s: s.replace_patient_chunks("P1", [CHUNK]),
    "score_patient_chunks": lambda s: s.score_patient_chunks("P1", [[0.1, 0.2, 0.3]], []),
    "handbook_sections": lambda s: s.handbook_sections(),
    "replace_handbook_sections": lambda s: s.replace_handbook_sections([SECTION]),
}


class _Conn:
    """A connection whose first statement fails the way a real one can: with row data and the DSN."""

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False

    def execute(self, *args, **kwargs):
        raise psycopg.OperationalError(f"{ROW_DETAIL} dsn={DSN}")

    def cursor(self):
        return self


def _connect_refused(*args, **kwargs):
    raise ConnectionError(f"could not connect using {DSN}")


@pytest.fixture(params=["cannot-connect", "statement-fails"])
def failing_store(request, monkeypatch):
    fake = _connect_refused if request.param == "cannot-connect" else lambda *a, **k: _Conn()
    monkeypatch.setattr(pg_vector_store.psycopg, "connect", fake)
    return PgVectorStore(DSN, 1, 1000)


def _shown(error: BaseException) -> str:
    return str(error) + repr(error) + "".join(traceback.format_exception(error))


@pytest.mark.parametrize("method", METHODS)
def test_every_public_method_raises_only_vector_store_error(failing_store, method):
    with pytest.raises(VectorStoreError):
        METHODS[method](failing_store)


@pytest.mark.parametrize("method", METHODS)
def test_a_vector_store_error_never_contains_the_dsn(failing_store, method):
    with pytest.raises(VectorStoreError) as caught:
        METHODS[method](failing_store)
    shown = _shown(caught.value)
    for part in (PASSWORD, "someone", "db.invalid", DSN):
        assert part not in shown


@pytest.mark.parametrize("method", METHODS)
def test_a_vector_store_error_never_contains_row_detail(failing_store, method):
    with pytest.raises(VectorStoreError) as caught:
        METHODS[method](failing_store)
    shown = _shown(caught.value)
    for part in (ROW_DETAIL, "P-SECRET", "N-SECRET", "NOTE-TEXT-SECRET"):
        assert part not in shown


@pytest.mark.parametrize("method", METHODS)
def test_a_vector_store_error_has_no_cause_and_no_context(failing_store, method):
    with pytest.raises(VectorStoreError) as caught:
        METHODS[method](failing_store)
    assert caught.value.__cause__ is None
    assert caught.value.__context__ is None
    assert caught.value.__suppress_context__ is True


def test_the_messages_are_fixed(monkeypatch):
    monkeypatch.setattr(pg_vector_store.psycopg, "connect", _connect_refused)
    with pytest.raises(VectorStoreError) as no_connection:
        PgVectorStore(DSN, 1, 1000).ping()
    monkeypatch.setattr(pg_vector_store.psycopg, "connect", lambda *a, **k: _Conn())
    with pytest.raises(VectorStoreError) as failed:
        PgVectorStore(DSN, 1, 1000).ping()
    assert str(no_connection.value) == "vector database: cannot connect"
    assert str(failed.value) == "vector database: request failed"


def test_constructing_a_store_does_not_connect(monkeypatch):
    def refuse(*args, **kwargs):
        raise AssertionError("connected")

    monkeypatch.setattr(pg_vector_store.psycopg, "connect", refuse)
    PgVectorStore(DSN, 1, 1000)


# --- only database and connection failures are turned into VectorStoreError (S2) ------------------


class _BugConn(_Conn):
    def __init__(self, error: BaseException):
        self.error = error

    def execute(self, *args, **kwargs):
        raise self.error


@pytest.mark.parametrize("error", [TypeError("bug"), ValueError("bug"), KeyError("bug"), AttributeError("bug")])
@pytest.mark.parametrize("method", METHODS)
def test_a_code_bug_propagates_unchanged_and_is_not_a_vector_store_error(monkeypatch, method, error):
    monkeypatch.setattr(pg_vector_store.psycopg, "connect", lambda *a, **k: _BugConn(error))
    with pytest.raises(type(error)) as caught:
        METHODS[method](PgVectorStore(DSN, 1, 1000))
    assert caught.value is error


@pytest.mark.parametrize("error", [KeyboardInterrupt(), SystemExit(3)])
def test_keyboard_interrupt_and_system_exit_are_never_caught(monkeypatch, error):
    monkeypatch.setattr(pg_vector_store.psycopg, "connect", lambda *a, **k: _BugConn(error))
    with pytest.raises(type(error)):
        PgVectorStore(DSN, 1, 1000).ping()


def test_a_bug_while_connecting_propagates_too(monkeypatch):
    def broken(*args, **kwargs):
        raise TypeError("bug in the call")

    monkeypatch.setattr(pg_vector_store.psycopg, "connect", broken)
    with pytest.raises(TypeError, match="bug in the call"):
        PgVectorStore(DSN, 1, 1000).ping()


def test_a_missing_migration_file_propagates_unchanged_and_never_connects(monkeypatch, tmp_path):
    class Folder:
        def glob(self, pattern):
            return [tmp_path / "001_missing.sql"]

    def refuse(*args, **kwargs):
        raise AssertionError("connected")

    monkeypatch.setattr(pg_vector_store, "MIGRATIONS", Folder())
    monkeypatch.setattr(pg_vector_store.psycopg, "connect", refuse)
    with pytest.raises(FileNotFoundError):
        PgVectorStore(DSN, 1, 1000).migrate()


class _CodeBugStore(PgVectorStore):
    def __init__(self):
        super().__init__(DSN, 1, 1000)
        self.calls = 0

    def migrate(self):
        self.calls += 1
        raise TypeError("bug")


def test_migrate_with_retry_fails_fast_on_a_code_bug():
    store, waits = _CodeBugStore(), []
    with pytest.raises(TypeError):
        pg_vector_store.migrate_with_retry(store, 10, 3, sleep=waits.append)
    assert store.calls == 1
    assert waits == []


def test_migrate_with_retry_retries_only_a_vector_store_error(monkeypatch):
    calls, waits = [], []

    class Flaky(PgVectorStore):
        def migrate(self):
            calls.append(1)
            if len(calls) < 3:
                raise VectorStoreError("vector database: cannot connect")

    pg_vector_store.migrate_with_retry(Flaky(DSN, 1, 1000), 5, 2, sleep=waits.append)
    assert len(calls) == 3
    assert waits == [2, 2]


@pytest.mark.parametrize("attempts", [0, -1])
def test_migrate_with_retry_rejects_fewer_than_one_attempt(attempts):
    store = _CodeBugStore()
    with pytest.raises(ValueError, match="attempts"):
        pg_vector_store.migrate_with_retry(store, attempts, 0, sleep=lambda s: None)
    assert store.calls == 0


# --- psycopg's own log lines carry the host, user and database (S1) --------------------------------

HOST, USER, DATABASE = "secret-host-9.invalid", "secret-user-9", "secret-db-9"


class _RollbackFails(psycopg.Connection):
    """A connection whose statement fails and whose rollback fails too. psycopg's __exit__ then logs a
    warning with the connection repr, which on a real connection has the host, user and database."""

    closed = False

    def __init__(self):  # no real connection
        pass

    def __repr__(self):
        return f"<psycopg.Connection host={HOST} user={USER} dbname={DATABASE}>"

    def execute(self, *args, **kwargs):
        raise psycopg.OperationalError("statement failed")

    def rollback(self):
        raise psycopg.OperationalError(f"server {HOST} closed the connection for {USER} on {DATABASE}")

    def close(self):
        pass


def test_psycopg_logs_never_show_the_host_the_user_or_the_database(monkeypatch, caplog):
    monkeypatch.setattr(pg_vector_store.psycopg, "connect", lambda *a, **k: _RollbackFails())
    with caplog.at_level(logging.DEBUG), pytest.raises(VectorStoreError):
        PgVectorStore(DSN, 1, 1000).ping()
    shown = "\n".join(f"{r.name} {r.getMessage()} {r.args}" for r in caplog.records)
    for part in (HOST, USER, DATABASE):
        assert part not in shown


# --- an empty or missing migrations folder fails loudly --------------------------------------------


@pytest.fixture
def refuse_connect(monkeypatch):
    def refuse(*args, **kwargs):
        raise AssertionError("connected")

    monkeypatch.setattr(pg_vector_store.psycopg, "connect", refuse)


def _folder(kind, tmp_path):
    if kind == "missing":
        return tmp_path / "no-such-folder"
    folder = tmp_path / "migrations"
    folder.mkdir()
    if kind == "only-other-files":
        (folder / "README.md").write_text("x")
        (folder / "001_init.sql.bak").write_text("SELECT 1")
        (folder / "notes.txt").write_text("x")
    return folder


@pytest.mark.parametrize("kind", ["missing", "empty", "only-other-files"])
def test_migrate_fails_loudly_without_sql_files_before_any_connection(monkeypatch, tmp_path, refuse_connect, kind):
    folder = _folder(kind, tmp_path)
    monkeypatch.setattr(pg_vector_store, "MIGRATIONS", folder)
    with pytest.raises(RuntimeError) as caught:
        PgVectorStore(DSN, 1, 1000).migrate()
    assert not isinstance(caught.value, VectorStoreError)  # a packaging problem, not a database failure
    assert str(caught.value) == "vector database: no migration files found"
    shown = _shown(caught.value)
    for part in (str(tmp_path), "no-such-folder", PASSWORD, "someone", "db.invalid"):
        assert part not in shown


@pytest.mark.parametrize("kind", ["missing", "empty", "only-other-files"])
def test_migrate_with_retry_does_not_retry_a_missing_migration_folder(monkeypatch, tmp_path, refuse_connect, kind):
    monkeypatch.setattr(pg_vector_store, "MIGRATIONS", _folder(kind, tmp_path))
    waits = []
    with pytest.raises(RuntimeError, match="no migration files found"):
        pg_vector_store.migrate_with_retry(PgVectorStore(DSN, 1, 1000), 10, 3, sleep=waits.append)
    assert waits == []  # one attempt only: a retry would have slept


def test_the_real_migrations_folder_has_sql_files_and_passes_the_check(monkeypatch):
    seen = []

    class Conn(_Conn):
        def execute(self, *args, **kwargs):
            seen.append(args[0])

    monkeypatch.setattr(pg_vector_store.psycopg, "connect", lambda *a, **k: Conn())
    PgVectorStore(DSN, 1, 1000).migrate()
    assert len(seen) >= 2  # the lock, then at least one migration script
