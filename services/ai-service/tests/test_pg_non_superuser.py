"""Stage C: migrate() works when the app connects as a plain owner of its database (no superuser, no
CREATEDB, no CREATEROLE) and the `vector` extension already exists, created by the admin. In
production the extension is created once by the admin (Stage D). Needs TEST_DATABASE_URL."""

import uuid

import psycopg
import pytest
from pg_support import POSTGRES_SKIP, TEST_DATABASE_URL
from psycopg import sql
from psycopg.conninfo import conninfo_to_dict, make_conninfo

from pg_vector_store import PgVectorStore
from vector_store import StoredChunk, StoredSection, VectorStoreError

pytestmark = POSTGRES_SKIP
ROLE_PASSWORD = "made-up-owner-pw-0001"


def test_migrate_runs_as_a_non_superuser_owner_when_the_extension_exists():
    suffix = uuid.uuid4().hex
    database, role = f"t_{suffix}", f"r_{suffix}"
    admin_info = conninfo_to_dict(TEST_DATABASE_URL)
    with psycopg.connect(TEST_DATABASE_URL, autocommit=True) as admin:
        admin.execute(
            sql.SQL("CREATE ROLE {} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE PASSWORD {}").format(
                sql.Identifier(role), sql.Literal(ROLE_PASSWORD)
            )
        )
        admin.execute(sql.SQL("CREATE DATABASE {} OWNER {}").format(sql.Identifier(database), sql.Identifier(role)))
    try:
        as_admin = make_conninfo(TEST_DATABASE_URL, **{**admin_info, "dbname": database})
        with psycopg.connect(as_admin, autocommit=True) as conn:
            conn.execute("CREATE EXTENSION IF NOT EXISTS vector")  # the admin does this, once
        as_owner = make_conninfo(
            TEST_DATABASE_URL, **{**admin_info, "dbname": database, "user": role, "password": ROLE_PASSWORD}
        )
        with psycopg.connect(as_owner) as conn:
            is_super = conn.execute("SELECT rolsuper FROM pg_roles WHERE rolname = current_user").fetchone()
        assert is_super == (False,)  # the test really runs without superuser rights

        store = PgVectorStore(as_owner, 5, 10000)
        store.migrate()
        store.migrate()  # and again: it only adds

        store.replace_patient_chunks("P1", [StoredChunk("N1", 0, "h", "m", "c", [0.1, 0.2, 0.3])])
        store.replace_handbook_sections([StoredSection("h", "m", "c", [0.1, 0.2, 0.3])])
        assert [c.note_id for c in store.patient_chunks("P1")] == ["N1"]
        assert len(store.handbook_sections()) == 1
        store.ping()
    finally:
        with psycopg.connect(TEST_DATABASE_URL, autocommit=True) as admin:
            admin.execute(sql.SQL("DROP DATABASE IF EXISTS {} WITH (FORCE)").format(sql.Identifier(database)))
            admin.execute(sql.SQL("DROP ROLE IF EXISTS {}").format(sql.Identifier(role)))


def test_migrate_as_a_non_superuser_owner_fails_when_the_extension_is_missing():
    """The negative control. In the pgvector/pgvector:0.8.0-pg17 image, pg_available_extension_versions
    says `vector` has superuser = true and trusted = false, so only a superuser can CREATE EXTENSION
    it. The app's own role cannot, and migrate() must then fail with the fixed error and leave nothing
    behind. So in production the admin must create the extension before the first start (Stage D)."""
    suffix = uuid.uuid4().hex
    database, role = f"t_{suffix}", f"r_{suffix}"
    admin_info = conninfo_to_dict(TEST_DATABASE_URL)
    with psycopg.connect(TEST_DATABASE_URL, autocommit=True) as admin:
        admin.execute(
            sql.SQL("CREATE ROLE {} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE PASSWORD {}").format(
                sql.Identifier(role), sql.Literal(ROLE_PASSWORD)
            )
        )
        admin.execute(sql.SQL("CREATE DATABASE {} OWNER {}").format(sql.Identifier(database), sql.Identifier(role)))
    try:
        as_admin = make_conninfo(TEST_DATABASE_URL, **{**admin_info, "dbname": database})
        with psycopg.connect(as_admin) as conn:
            assert conn.execute("SELECT count(*) FROM pg_extension WHERE extname = 'vector'").fetchone() == (0,)
            trusted = conn.execute(
                "SELECT trusted FROM pg_available_extension_versions WHERE name = 'vector' LIMIT 1"
            ).fetchone()
        assert trusted == (False,)  # if this ever becomes True, Stage D needs no admin step: revisit

        as_owner = make_conninfo(
            TEST_DATABASE_URL, **{**admin_info, "dbname": database, "user": role, "password": ROLE_PASSWORD}
        )
        with pytest.raises(VectorStoreError, match="^vector database: request failed$"):
            PgVectorStore(as_owner, 5, 10000).migrate()

        with psycopg.connect(as_admin) as conn:  # nothing was left half-done
            assert conn.execute("SELECT count(*) FROM pg_extension WHERE extname = 'vector'").fetchone() == (0,)
            assert conn.execute("SELECT to_regclass('patient_chunks')").fetchone() == (None,)
    finally:
        with psycopg.connect(TEST_DATABASE_URL, autocommit=True) as admin:
            admin.execute(sql.SQL("DROP DATABASE IF EXISTS {} WITH (FORCE)").format(sql.Identifier(database)))
            admin.execute(sql.SQL("DROP ROLE IF EXISTS {}").format(sql.Identifier(role)))
