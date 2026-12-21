"""The VectorStore in Postgres with pgvector (decision 52 and 54). Exact cosine scan of one patient's
rows, no index yet. Queries are parameterized and every patient method takes `patient_id`. A new
short connection per call, so no pool and no state; the database is derived data and is rebuilt from
the notes. Nothing here logs, and no text is stored or sent: ids, hashes and vectors only.
"""

import math
from collections.abc import Collection
from pathlib import Path

import psycopg

from config import Settings
from vector_store import Score, StoredChunk, StoredSection, Vector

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
        except Exception:  # noqa: BLE001, S110 - whatever it was, none of it may be shown
            pass
        raise RuntimeError("vector database: cannot connect")  # outside the except: no __context__

    def migrate(self) -> None:
        """Runs every migrations/*.sql in name order. They only add, so running again changes nothing."""
        with self._connect() as conn:  # one transaction
            conn.execute("SELECT pg_advisory_xact_lock(%s)", (_MIGRATION_LOCK,))
            for path in sorted(MIGRATIONS.glob("*.sql")):
                conn.execute(path.read_text(encoding="utf-8"))

    def patient_chunks(self, patient_id: str) -> list[StoredChunk]:
        with self._connect() as conn:
            found = conn.execute(
                "SELECT note_id, chunk_no, text_hmac, model_id, chunker, embedding::text "
                "FROM patient_chunks WHERE patient_id = %s ORDER BY note_id, chunk_no",
                (patient_id,),
            ).fetchall()
        return [StoredChunk(n, k, h, m, c, _parse(v)) for n, k, h, m, c, v in found]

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

    def handbook_sections(self) -> list[StoredSection]:
        with self._connect() as conn:
            found = conn.execute(
                "SELECT text_hmac, model_id, chunker, embedding::text FROM handbook_sections ORDER BY text_hmac"
            ).fetchall()
        return [StoredSection(h, m, c, _parse(v)) for h, m, c, v in found]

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
