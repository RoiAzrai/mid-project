"""Postgres for the store tests. TEST_DATABASE_URL is a server that can create and drop a database and
has the pgvector extension available; the tests never touch any other database. Without it the
Postgres tests are skipped. Synthetic data only."""

import os
import uuid
from contextlib import contextmanager

import psycopg
import pytest
from psycopg import sql
from psycopg.conninfo import conninfo_to_dict, make_conninfo

TEST_DATABASE_URL = os.environ.get("TEST_DATABASE_URL")
POSTGRES_SKIP = pytest.mark.skipif(not TEST_DATABASE_URL, reason="TEST_DATABASE_URL is not set")


@contextmanager
def temporary_database():
    """A new empty database for one test, migrated, dropped at the end. Yields the store."""
    from pg_vector_store import PgVectorStore

    name = f"t_{uuid.uuid4().hex}"
    with psycopg.connect(TEST_DATABASE_URL, autocommit=True) as admin:
        admin.execute(sql.SQL("CREATE DATABASE {}").format(sql.Identifier(name)))
    url = make_conninfo(TEST_DATABASE_URL, **{**conninfo_to_dict(TEST_DATABASE_URL), "dbname": name})
    try:
        store = PgVectorStore(url, 5, 10000)
        store.migrate()
        store.database_url_for_tests = url
        yield store
    finally:
        with psycopg.connect(TEST_DATABASE_URL, autocommit=True) as admin:
            admin.execute(sql.SQL("DROP DATABASE IF EXISTS {} WITH (FORCE)").format(sql.Identifier(name)))
