"""The VectorStore in Postgres with pgvector (decision 52 and 54). Exact cosine scan of one patient's
rows, no index yet. Queries are parameterized and every patient method takes `patient_id`. A new
short connection per call, so no pool and no state; the database is derived data and is rebuilt from
the notes. No text is stored or sent: ids, hashes and vectors only. The only log lines are the attempt
numbers of migrate_with_retry; psycopg's own logger is silenced (see below), because its lines carry
the host, user and database of a connection.
"""

import functools
import logging
import math
import time
from collections.abc import Callable, Collection
from pathlib import Path

import psycopg

from config import Settings
from vector_store import Score, StoredChunk, StoredSection, Vector, VectorStoreError

logger = logging.getLogger(__name__)

# psycopg logs a warning on a failed rollback with the repr of the connection (host, port, user and
# database), and a debug line "connection failed: host=...". Neither may reach a log.
_psycopg_logger = logging.getLogger("psycopg")
_psycopg_logger.setLevel(logging.CRITICAL)
_psycopg_logger.propagate = False
_psycopg_logger.addHandler(logging.NullHandler())  # so a CRITICAL line is not printed by logging's last resort

# What a database or connection failure is: psycopg's own errors, and the OS errors of a socket.
# Anything else is a bug in our code and propagates unchanged.
_DATABASE_ERRORS = (psycopg.Error, OSError)

MIGRATIONS = Path(__file__).parent / "migrations"
# Advisory locks (transaction level, so they go with the transaction). One number for "a migration is
# running", so two instances starting together run it one by one; one for the handbook, which has one
# set of rows; and, for the patients, a two-number lock (this namespace and a hash of the patient id),
# which can never equal the one-number locks. Two processes replacing the same rows wait for each other.
_MIGRATION_LOCK = 5_201_001
HANDBOOK_LOCK = 5_201_002
PATIENT_LOCK_NAMESPACE = 5_201


def _literal(vector: Vector) -> str:
    """The pgvector text form, sent as a parameter and cast with ::vector."""
    return "[" + ",".join(repr(float(x)) for x in vector) + "]"


def _parse(text: str) -> Vector:
    return [float(x) for x in text.strip("[]").split(",")] if text.strip("[]") else []


def _only_vector_store_error(method):
    """A database or connection failure (psycopg.Error, OSError) becomes a VectorStoreError with a fixed
    message, no cause and no context: a psycopg error can carry the connection URL, a statement or a
    row. It is raised outside the `except`, so Python links nothing to it. Any other exception is a bug
    and propagates unchanged."""

    @functools.wraps(method)
    def wrapper(*args, **kwargs):
        try:
            return method(*args, **kwargs)
        except VectorStoreError:
            raise  # already fixed and clean (raised by _connect)
        except _DATABASE_ERRORS:  # a bug (TypeError and the like) is not caught; neither is KeyboardInterrupt
            pass
        raise VectorStoreError("vector database: request failed") from None

    return wrapper


def migrate_with_retry(
    store: "PgVectorStore", attempts: int, delay_seconds: float, sleep: Callable[[float], None] = time.sleep
) -> None:
    """migrate() up to `attempts` times, `delay_seconds` apart (none after the last). The last failure
    is raised: the service must not start without its tables. Only the attempt numbers are logged. Only a
    VectorStoreError is retried: a bug in the code fails on the first attempt."""
    if attempts < 1:
        raise ValueError("attempts must be at least 1")
    for attempt in range(1, attempts + 1):
        try:
            return store.migrate()
        except VectorStoreError:
            logger.warning("vector database: migration failed, attempt %s of %s", attempt, attempts)
            if attempt == attempts:
                raise
            sleep(delay_seconds)


class PgVectorStore:
    def __init__(self, database_url: str, connect_timeout_seconds: int, statement_timeout_ms: int):
        self._url = database_url
        self._timeout = connect_timeout_seconds
        self._statement_timeout = statement_timeout_ms

    @classmethod
    def from_settings(cls, settings: Settings) -> "PgVectorStore":
        if settings.database_url is None:
            raise RuntimeError("DATABASE_URL is not set")
        return cls(
            settings.database_url.get_secret_value(),
            settings.database_connect_timeout_seconds,
            settings.database_statement_timeout_ms,
        )

    def _connect(self) -> psycopg.Connection:
        """A failure raises one fixed message and nothing else: the psycopg error of a malformed or
        refused DSN can carry the password, so it is neither chained nor kept as context."""
        try:
            return psycopg.connect(
                self._url,
                connect_timeout=self._timeout,
                options=f"-c statement_timeout={self._statement_timeout}",
            )
        except _DATABASE_ERRORS:  # whatever it said, none of it may be shown
            pass
        raise VectorStoreError("vector database: cannot connect") from None  # outside the except: no __context__

    @_only_vector_store_error
    def ping(self) -> None:
        """SELECT 1, with the connect and statement timeouts. For /ready."""
        with self._connect() as conn:
            conn.execute("SELECT 1")

    def migrate(self) -> None:
        """Runs every migrations/*.sql in name order. They only add, so running again changes nothing.
        The files are read first, outside the error wrapper: a missing file is a packaging bug, not a
        database failure, and must not be retried or hidden. No .sql file at all (a missing or empty
        folder, as in a bad image) is the same kind of problem: a plain RuntimeError, not a
        VectorStoreError, with a fixed message that has no path, raised before any connection."""
        scripts = [path.read_text(encoding="utf-8") for path in sorted(MIGRATIONS.glob("*.sql"))]
        if not scripts:
            raise RuntimeError("vector database: no migration files found")
        self._run_migrations(scripts)

    @_only_vector_store_error
    def _run_migrations(self, scripts: list[str]) -> None:
        with self._connect() as conn:  # one transaction
            conn.execute("SELECT pg_advisory_xact_lock(%s)", (_MIGRATION_LOCK,))
            for script in scripts:
                conn.execute(script)

    @_only_vector_store_error
    def patient_chunks(self, patient_id: str) -> list[StoredChunk]:
        with self._connect() as conn:
            found = conn.execute(
                "SELECT note_id, chunk_no, text_hmac, model_id, chunker, embedding::text "
                "FROM patient_chunks WHERE patient_id = %s ORDER BY note_id, chunk_no",
                (patient_id,),
            ).fetchall()
        return [StoredChunk(n, k, h, m, c, _parse(v)) for n, k, h, m, c, v in found]

    @_only_vector_store_error
    def replace_patient_chunks(self, patient_id: str, chunks: list[StoredChunk]) -> None:
        with self._connect() as conn:  # one transaction: a failure leaves the old rows
            conn.execute("SELECT pg_advisory_xact_lock(%s, hashtext(%s))", (PATIENT_LOCK_NAMESPACE, patient_id))
            conn.execute("DELETE FROM patient_chunks WHERE patient_id = %s", (patient_id,))
            with conn.cursor() as cur:
                cur.executemany(
                    "INSERT INTO patient_chunks "
                    "(patient_id, note_id, chunk_no, text_hmac, chunker, model_id, dimension, embedding) "
                    "VALUES (%s, %s, %s, %s, %s, %s, %s, %s::vector)",
                    [
                        (patient_id, c.note_id, c.chunk_no, c.text_sha256, c.chunker, c.model_id,
                         len(c.vector), _literal(c.vector))
                        for c in chunks
                    ],
                )  # fmt: skip

    @_only_vector_store_error
    def score_patient_chunks(
        self, patient_id: str, queries: list[Vector], skip: Collection[str]
    ) -> list[Score]:
        best: dict[tuple[str, int], Score] = {}
        with self._connect() as conn:
            for query in queries:
                found = conn.execute(
                    "SELECT note_id, chunk_no, text_hmac, 1 - (embedding <=> %s::vector) "
                    "FROM patient_chunks "
                    "WHERE patient_id = %s AND dimension = %s AND NOT (note_id = ANY(%s::text[])) "
                    "ORDER BY note_id, chunk_no",
                    (_literal(query), patient_id, len(query), list(skip)),
                ).fetchall()
                for note_id, chunk_no, digest, score in found:
                    score = 0.0 if score is None or math.isnan(score) else float(score)  # a zero vector
                    old = best.get((note_id, chunk_no))
                    if old is None or score > old.score:
                        best[(note_id, chunk_no)] = Score(note_id, chunk_no, digest, score)
        return list(best.values())

    @_only_vector_store_error
    def handbook_sections(self) -> list[StoredSection]:
        with self._connect() as conn:
            found = conn.execute(
                "SELECT text_hmac, model_id, chunker, embedding::text FROM handbook_sections ORDER BY text_hmac"
            ).fetchall()
        return [StoredSection(h, m, c, _parse(v)) for h, m, c, v in found]

    @_only_vector_store_error
    def replace_handbook_sections(self, sections: list[StoredSection]) -> None:
        with self._connect() as conn:
            conn.execute("SELECT pg_advisory_xact_lock(%s)", (HANDBOOK_LOCK,))
            conn.execute("DELETE FROM handbook_sections")
            with conn.cursor() as cur:
                cur.executemany(
                    "INSERT INTO handbook_sections (text_hmac, chunker, model_id, dimension, embedding) "
                    "VALUES (%s, %s, %s, %s, %s::vector)",
                    [(s.text_sha256, s.chunker, s.model_id, len(s.vector), _literal(s.vector)) for s in sections],
                )
