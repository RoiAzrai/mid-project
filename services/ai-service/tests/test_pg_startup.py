"""Stage C: building the Postgres store, migrate() in the lifespan with a bounded retry, /ready, the
Hebrew message for a database failure, and the Dockerfile. No database and no network: the store is a
fake or psycopg.connect is replaced."""

import importlib
import logging
import sys
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

import main
import pg_vector_store
from config import get_settings
from conftest import DEV_ENV
from pg_vector_store import PgVectorStore
from vector_store import InMemoryVectorStore, VectorStoreError, build_vector_store

PASSWORD = "made-up-pw-4417"
DSN = f"postgresql://someone:{PASSWORD}@db.invalid/none"
POSTGRES_ENV = {"RAG_STORE": "postgres", "DATABASE_URL": DSN, "DATABASE_MIGRATE_DELAY_SECONDS": "0"}
SERVICE_DIR = Path(__file__).parent.parent


def postgres_env(monkeypatch, **extra):
    for key, value in {**POSTGRES_ENV, **extra}.items():
        monkeypatch.setenv(key, value)


@pytest.fixture
def no_connection(monkeypatch):
    """Any connection attempt fails the test."""
    attempts = []

    def refuse(*args, **kwargs):
        attempts.append(1)
        raise AssertionError("a connection was opened")

    monkeypatch.setattr(pg_vector_store.psycopg, "connect", refuse)
    return attempts


class FakePg(PgVectorStore):
    """A store that fails `failures` times to migrate, then works. Counts the calls."""

    def __init__(self, failures=0, ping_fails=False):
        super().__init__(DSN, 1, 1000)
        self.failures, self.ping_fails = failures, ping_fails
        self.migrations = self.pings = 0

    def migrate(self):
        self.migrations += 1
        if self.migrations <= self.failures:
            raise VectorStoreError("vector database: cannot connect")

    def ping(self):
        self.pings += 1
        if self.ping_fails:
            raise VectorStoreError("vector database: cannot connect")

    def handbook_sections(self):
        raise VectorStoreError("vector database: cannot connect")

    def patient_chunks(self, patient_id):
        raise VectorStoreError("vector database: cannot connect")


def app_with(monkeypatch, store, **env):
    for key, value in {**POSTGRES_ENV, **env}.items():
        monkeypatch.setenv(key, value)
    monkeypatch.setattr(main, "build_vector_store", lambda settings: store)
    return main.create_app()


# --- building the store: nothing connects --------------------------------------------------


def test_postgres_builds_a_pg_store_and_does_not_connect(monkeypatch, no_connection):
    postgres_env(monkeypatch)
    store = build_vector_store(get_settings())
    assert isinstance(store, PgVectorStore)
    assert no_connection == []


def test_creating_the_app_with_postgres_opens_no_connection(monkeypatch, no_connection):
    postgres_env(monkeypatch)
    assert isinstance(main.create_app().state.vector_store, PgVectorStore)
    assert no_connection == []


def test_importing_main_with_postgres_opens_no_connection(monkeypatch, no_connection):
    postgres_env(monkeypatch)
    monkeypatch.delitem(sys.modules, "main")
    try:
        importlib.import_module("main")
    finally:
        sys.modules["main"] = main  # the other tests keep the module they imported
    assert no_connection == []


def test_memory_never_touches_a_database(monkeypatch, no_connection):
    store = build_vector_store(get_settings())
    assert isinstance(store, InMemoryVectorStore)
    with TestClient(main.create_app()) as client:
        assert client.get("/ready").status_code == 200
    assert no_connection == []


# --- migrate in the lifespan, with a bounded retry ------------------------------------------


def test_the_lifespan_migrates_once_when_the_database_is_there(monkeypatch):
    store = FakePg()
    with TestClient(app_with(monkeypatch, store)):
        assert store.migrations == 1


def test_a_database_that_comes_up_late_is_waited_for(monkeypatch):
    store = FakePg(failures=2)
    with TestClient(app_with(monkeypatch, store, DATABASE_MIGRATE_ATTEMPTS="5")):
        assert store.migrations == 3


def test_the_retry_count_is_the_setting_and_then_the_service_does_not_start(monkeypatch):
    store = FakePg(failures=99)
    app = app_with(monkeypatch, store, DATABASE_MIGRATE_ATTEMPTS="4")
    with pytest.raises(VectorStoreError), TestClient(app):
        pass
    assert store.migrations == 4


def test_the_retry_waits_between_attempts_and_not_after_the_last(monkeypatch):
    waits = []
    store = FakePg(failures=99)
    with pytest.raises(VectorStoreError):
        pg_vector_store.migrate_with_retry(store, 3, 1.5, sleep=waits.append)
    assert waits == [1.5, 1.5]


def test_a_failed_migration_logs_no_dsn_and_no_exception_text(monkeypatch, caplog):
    store = FakePg(failures=99)
    app = app_with(monkeypatch, store, DATABASE_MIGRATE_ATTEMPTS="2")
    with caplog.at_level(logging.DEBUG), pytest.raises(VectorStoreError), TestClient(app):
        pass
    assert caplog.records
    assert PASSWORD not in caplog.text and "db.invalid" not in caplog.text and "cannot connect" not in caplog.text


def test_memory_does_not_migrate(monkeypatch):
    calls = []
    monkeypatch.setattr(PgVectorStore, "migrate", lambda self: calls.append(1))
    with TestClient(main.create_app()):
        pass
    assert calls == []


def test_a_failing_real_store_stops_startup_without_leaking(monkeypatch):
    postgres_env(monkeypatch, DATABASE_MIGRATE_ATTEMPTS="2", DATABASE_CONNECT_TIMEOUT_SECONDS="1")
    monkeypatch.setattr(
        pg_vector_store.psycopg, "connect", lambda *a, **k: (_ for _ in ()).throw(OSError(DSN))
    )
    with pytest.raises(VectorStoreError) as caught, TestClient(main.create_app()):
        pass
    assert PASSWORD not in str(caught.value) + repr(caught.value)
    assert caught.value.__cause__ is None


@pytest.mark.parametrize(
    "key,value",
    [
        ("DATABASE_MIGRATE_ATTEMPTS", "0"),
        ("DATABASE_MIGRATE_ATTEMPTS", "-1"),
        ("DATABASE_MIGRATE_ATTEMPTS", "101"),
        ("DATABASE_MIGRATE_ATTEMPTS", "abc"),
        ("DATABASE_MIGRATE_DELAY_SECONDS", "-1"),
        ("DATABASE_MIGRATE_DELAY_SECONDS", "601"),
        ("DATABASE_MIGRATE_DELAY_SECONDS", "abc"),
    ],
)
def test_bad_migration_retry_settings_stop_startup(monkeypatch, key, value):
    monkeypatch.setenv(key, value)
    with pytest.raises(RuntimeError, match=key):
        get_settings()


@pytest.mark.parametrize(
    "key,value,field,expected",
    [
        ("DATABASE_MIGRATE_ATTEMPTS", "1", "database_migrate_attempts", 1),
        ("DATABASE_MIGRATE_ATTEMPTS", "100", "database_migrate_attempts", 100),
        ("DATABASE_MIGRATE_DELAY_SECONDS", "0", "database_migrate_delay_seconds", 0),
        ("DATABASE_MIGRATE_DELAY_SECONDS", "600", "database_migrate_delay_seconds", 600),
    ],
)
def test_the_migration_retry_settings_accept_the_range_edges(monkeypatch, key, value, field, expected):
    monkeypatch.setenv(key, value)
    assert getattr(get_settings(), field) == expected


def test_the_retry_settings_have_safe_defaults(monkeypatch):
    settings = get_settings()
    assert (settings.database_migrate_attempts, settings.database_migrate_delay_seconds) == (10, 3)


def test_the_default_store_is_memory_in_every_example_file():
    root = SERVICE_DIR.parent.parent
    for path in (SERVICE_DIR / ".env.example", root / ".env.example", root / "scripts/local/make-env.sh"):
        lines = [line.strip() for line in path.read_text().splitlines()]
        assert any("RAG_STORE=memory" in line for line in lines if not line.startswith("#")), path
        assert not any("RAG_STORE=postgres" in line for line in lines if not line.startswith("#")), path


def test_the_test_settings_use_memory():
    assert DEV_ENV["RAG_STORE"] == "memory"


# --- /ready ------------------------------------------------------------------------------------


def test_ready_with_memory_is_200_and_pings_nothing(monkeypatch, no_connection):
    with TestClient(main.create_app()) as client:
        response = client.get("/ready")
    assert (response.status_code, response.json()) == (200, {"status": "ok", "store": "memory"})
    assert no_connection == []


def test_ready_with_postgres_pings_and_is_200(monkeypatch):
    store = FakePg()
    with TestClient(app_with(monkeypatch, store)) as client:
        response = client.get("/ready")
    assert (response.status_code, response.json()) == (200, {"status": "ok", "store": "postgres"})
    assert store.pings == 1


def test_ready_is_503_with_a_fixed_body_when_the_database_fails(monkeypatch):
    store = FakePg(ping_fails=True)
    with TestClient(app_with(monkeypatch, store)) as client:
        response = client.get("/ready")
    assert response.status_code == 503
    assert response.json() == {"status": "unavailable", "store": "postgres"}


def test_ready_never_shows_the_dsn_the_host_the_password_or_an_exception(monkeypatch):
    postgres_env(monkeypatch, DATABASE_MIGRATE_ATTEMPTS="1")
    monkeypatch.setattr(PgVectorStore, "migrate", lambda self: None)
    monkeypatch.setattr(
        pg_vector_store.psycopg, "connect", lambda *a, **k: (_ for _ in ()).throw(OSError(DSN))
    )
    with TestClient(main.create_app()) as client:
        response = client.get("/ready")
    assert response.status_code == 503
    for part in (PASSWORD, "someone", "db.invalid", "postgresql", "OSError", "connect"):
        assert part not in response.text


def test_ready_needs_no_token(monkeypatch):
    with TestClient(main.create_app()) as client:
        assert client.get("/ready").status_code == 200


def test_health_is_unchanged_and_never_pings(monkeypatch):
    store = FakePg(ping_fails=True)
    with TestClient(app_with(monkeypatch, store)) as client:
        response = client.get("/health")
    assert (response.status_code, response.json()) == (200, {"status": "ok", "service": "ai-service"})
    assert store.pings == 0


# --- the Dockerfile -----------------------------------------------------------------------------


def test_the_dockerfile_copies_the_migrations_folder():
    lines = [line.strip() for line in (SERVICE_DIR / "Dockerfile").read_text().splitlines()]
    copies = [line.split()[1:] for line in lines if line.startswith("COPY") and "--from" not in line]
    assert any(args[:-1] == ["migrations"] and args[-1].rstrip("/") in ("./migrations", "migrations") for args in copies), copies
    assert (SERVICE_DIR / "migrations" / "001_rag_vectors.sql").is_file()
