"""The two RAG collections: patient_records and clinic_handbook. Nothing here logs.

The text is kept in memory, from the notes the caller just got from records-service with the
therapist's own token. The vectors are in a VectorStore, with no text: each is kept with the hash
of its text, the embedding model id and a chunker fingerprint, so only a chunk with no matching
entry is embedded. A search reads one patient's chunks only, and a hit counts only if it matches a
chunk of a note in the latest sync. Access is not checked here.
"""

import hashlib
import hmac
import logging
import re
import secrets
import threading
from collections.abc import Collection, Iterable
from dataclasses import dataclass, field
from datetime import UTC, datetime
from pathlib import Path
from typing import Generic, Protocol, TypeVar

from config import Settings
from embedder import Embedder, EmbeddingError
from handbook_loader import (
    HANDBOOK_DIR,
    HandbookChunk,
    HandbookDocument,
    HandbookError,
    Limits,
    load_documents,
    parse_documents,
)
from records_client import Note
from vector_store import InMemoryVectorStore, StoredChunk, StoredSection, VectorStore, cosine

logger = logging.getLogger(__name__)

# PDFs are not indexed, nor a note saved from a brief, and a note of the other types only once it
# is approved.
INDEXED_TYPES = ("written", "audio")
HOMEWORK_LABEL = "משימות בית:"
# Part of the chunker fingerprint. Raise it when `_split` or the text it is given changes, so every
# stored vector of the old cut is embedded again.
SPLITTER_VERSION = "1"
HANDBOOK_CHUNKER = "handbook-sections-1"

Chunk = TypeVar("Chunk")
Vector = list[float]


@dataclass(frozen=True)
class RecordChunk:
    chunk_id: str
    patient_id: str
    note_id: str
    created_at: str
    text: str = field(repr=False)  # never in a log or a traceback


@dataclass(frozen=True)
class RecordNote:
    """A whole note as the brief reads it: its text and its homework."""

    note_id: str
    created_at: str
    text: str = field(repr=False)  # never in a log or a traceback


@dataclass(frozen=True)
class Hit(Generic[Chunk]):
    chunk: Chunk
    score: float


@dataclass(frozen=True)
class _IndexedNote:
    note: RecordNote
    chunks: dict[int, tuple[RecordChunk, str]]  # chunk number: the chunk and the keyed HMAC of its text


# Used when RAG_HASH_KEY is not set (RAG_STORE=memory only; the setting is required for postgres). The
# vectors of a memory store do not outlive the process, so a key made for the process is enough.
_PROCESS_KEY = secrets.token_bytes(32)


def _text_hash(settings: Settings, scope: str, text: str) -> str:
    """HMAC-SHA256 of the text with the secret key (decision 52(h)(i)), as hex. A bare hash of a short
    chunk can be guessed by anyone who reads a shared store; this cannot without the key.
    `scope` keeps two equal texts apart: a patient chunk is hashed with its patient id, so the same
    text of two patients gives two hashes and the stored hash cannot link them; the handbook has its
    own label, so a chunk and a section can never share a hash."""
    key = settings.rag_hash_key.get_secret_value().encode() if settings.rag_hash_key else _PROCESS_KEY
    return hmac.new(key, f"{scope}\0{text}".encode(), hashlib.sha256).hexdigest()


def _patient_scope(patient_id: str) -> str:
    return f"patient\0{patient_id}"


_HANDBOOK_SCOPE = "handbook"


def _split(text: str, size: int, overlap: int) -> list[str]:
    """Pieces of at most `size` characters, cut between words so no number is cut in half."""
    spaced = re.sub(r"\s", " ", text)  # the same length, so the positions match
    pieces, start = [], 0
    while True:
        end = start + size
        if end >= len(text):
            return [*pieces, text[start:].strip()]
        cut = spaced.rfind(" ", start + overlap + 1, end + 1)
        end = cut if cut != -1 else end
        pieces.append(text[start:end].strip())
        start = end - overlap
        if spaced[start - 1] != " ":
            space = spaced.find(" ", start, end)
            start = space + 1 if space != -1 else start


def _search(
    chunks: Iterable[tuple[Chunk, Vector]],
    queries: list[str],
    embedder: Embedder,
    min_similarity: float,
    top_k: int | None,
) -> list[Hit[Chunk]]:
    """The chunks over all the queries together, each by its best query, best first; at most
    `top_k` of them, or all of them when it is None."""
    chunks = list(chunks)
    if not chunks or not queries:
        return []
    vectors = [embedder.embed(query) for query in queries]
    hits = [Hit(chunk, max(cosine(q, vector) for q in vectors)) for chunk, vector in chunks]
    hits = [hit for hit in hits if hit.score >= min_similarity]
    return sorted(hits, key=lambda hit: hit.score, reverse=True)[:top_k]


class PatientRecordsIndex:
    def __init__(self, settings: Settings, embedder: Embedder, store: VectorStore | None = None):
        self._settings = settings
        self._embedder = embedder
        self._store = store if store is not None else InMemoryVectorStore()
        self._patients: dict[str, dict[str, _IndexedNote]] = {}
        # One lock per patient: a sync of one patient never waits for another's.
        self._patient_locks: dict[str, threading.Lock] = {}
        self._locks_guard = threading.Lock()

    def _lock_of(self, patient_id: str) -> threading.Lock:
        with self._locks_guard:
            return self._patient_locks.setdefault(patient_id, threading.Lock())

    @property
    def _chunker(self) -> str:
        s = self._settings
        return f"{s.rag_chunk_chars}:{s.rag_chunk_overlap_chars}:{SPLITTER_VERSION}"

    def sync(self, patient_id: str, notes: list[Note]) -> None:
        """Makes the patient's chunks match `notes`, which are all of that patient's notes.

        Only a chunk with no stored vector of the same text, model and chunker is embedded, and a
        stored vector that matches no chunk is dropped. Everything is embedded before the store or
        the text changes, so a failure changes nothing. The store and the text change together, under
        the patient's lock, so two syncs of one patient cannot leave them from different notes.
        """
        with self._lock_of(patient_id):
            self._sync(patient_id, notes)

    def _sync(self, patient_id: str, notes: list[Note]) -> None:
        model_id, chunker = self._embedder.model_id or "", self._chunker
        dimension = self._settings.embedding_dimensions
        known = {
            (c.note_id, c.text_sha256): c
            for c in self._store.patient_chunks(patient_id)
            if c.model_id == model_id and c.chunker == chunker and len(c.vector) == dimension
        }
        new: dict[str, _IndexedNote] = {}
        rows: list[StoredChunk] = []
        for note in notes:
            if note.type not in INDEXED_TYPES or note.status != "approved" or note.from_brief:
                continue
            indexed = self._index(patient_id, note)
            new[note.note_id] = indexed
            for number, (chunk, digest) in indexed.chunks.items():
                row = known.get((note.note_id, digest))
                if row is None:
                    row = StoredChunk(
                        note.note_id, number, digest, model_id, chunker, self._embedder.embed(chunk.text)
                    )
                    known[(note.note_id, digest)] = row
                rows.append(StoredChunk(note.note_id, number, digest, model_id, chunker, row.vector))
        self._store.replace_patient_chunks(patient_id, rows)
        self._patients[patient_id] = new

    def notes(self, patient_id: str) -> list[RecordNote]:
        """The patient's indexed notes that have text, whole, oldest first."""
        notes = [indexed.note for indexed in self._patients.get(patient_id, {}).values()]
        return sorted(
            (note for note in notes if note.text),
            key=lambda note: (datetime.fromisoformat(note.created_at), note.note_id),
        )

    def search(
        self, patient_id: str, queries: list[str], skip: Collection[str] = ()
    ) -> list[Hit[RecordChunk]]:
        """Every chunk above the threshold, best first, but none of the notes in `skip`. The
        brief's size budget, not a count, decides how many it takes."""
        notes = self._patients.get(patient_id, {})
        if not queries or not any(n.chunks for note_id, n in notes.items() if note_id not in skip):
            return []
        vectors = [self._embedder.embed(query) for query in queries]
        hits = []
        for stored in self._store.score_patient_chunks(patient_id, vectors, skip):
            indexed = notes.get(stored.note_id)
            current = indexed.chunks.get(stored.chunk_no) if indexed else None
            # Only a chunk of a note in the latest sync, with the same text it was made from.
            if current is None or current[1] != stored.text_sha256:
                continue
            if stored.score >= self._settings.rag_min_similarity:
                hits.append(Hit(current[0], stored.score))
        return sorted(hits, key=lambda hit: hit.score, reverse=True)

    def _index(self, patient_id: str, note: Note) -> _IndexedNote:
        homework = f"{HOMEWORK_LABEL}\n{note.homework.strip()}" if note.homework else ""
        text = "\n\n".join(part for part in ((note.text or "").strip(), homework) if part)
        pieces = (
            _split(text, self._settings.rag_chunk_chars, self._settings.rag_chunk_overlap_chars)
            if text
            else []
        )
        chunks = {
            number: (
                RecordChunk(f"{note.note_id}#{number}", patient_id, note.note_id, note.created_at, piece),
                _text_hash(self._settings, _patient_scope(patient_id), piece),
            )
            for number, piece in enumerate(pieces, 1)
        }
        return _IndexedNote(RecordNote(note.note_id, note.created_at, text), chunks)


class HandbookSource(Protocol):
    def fetch(self) -> list[HandbookDocument] | None:
        """The documents, or None when there are none or the source cannot answer."""


@dataclass(frozen=True)
class _Built:
    chunks: list[tuple[HandbookChunk, Vector]]
    documents: int
    generation: int
    built_at: datetime
    origin: str  # "records" (first search), "repo" (the fallback) or "posted"

    def summary(self) -> dict:
        """Counts and the time only: no text, no id."""
        return {
            "indexed": True,
            "documents": self.documents,
            "chunks": len(self.chunks),
            "generation": self.generation,
            "built_at": self.built_at.isoformat(),
            "origin": self.origin,
        }


class HandbookIndex:
    """The clinic handbook in memory. A new set is built aside and swapped in with one assignment,
    so a set that fails (bad text, too many sections, the model down) leaves the old index in place.
    The vector of a section is kept in the store by the hash of its text, with the model id, so an
    unchanged section is not embedded again. After a restart that holds only with a durable store
    (Postgres, a later stage): with RAG_STORE=memory a restart embeds every section again. The search
    itself stays here.
    """

    def __init__(
        self,
        settings: Settings,
        embedder: Embedder,
        directory: Path = HANDBOOK_DIR,
        source: HandbookSource | None = None,
        store: VectorStore | None = None,
    ):
        self._settings = settings
        self._embedder = embedder
        self._store = store if store is not None else InMemoryVectorStore()
        self._directory = directory
        self._source = source
        self._limits = Limits(
            max_file_bytes=settings.handbook_max_file_bytes,
            max_files=settings.handbook_max_files,
            max_chunks=settings.handbook_max_chunks,
            max_section_chars=settings.handbook_max_section_chars,
        )
        self._built: _Built | None = None
        self._lock = threading.Lock()

    def versions(self) -> frozenset[str]:
        """The version of every document in the index, for the assistant's number check. Empty when
        the index cannot be built: then no version is accepted."""
        try:
            built = self._built or self._build_first()
        except (HandbookError, EmbeddingError):
            return frozenset()
        return frozenset(chunk.version for chunk, _ in built.chunks)

    def search(self, queries: list[str]) -> list[Hit[HandbookChunk]]:
        built = self._built or self._build_first()
        return _search(
            built.chunks,
            queries,
            self._embedder,
            self._settings.rag_min_similarity,
            self._settings.rag_handbook_top_k,
        )

    def replace(self, documents: list[HandbookDocument]) -> dict:
        """Indexes this set in place of the current one. Raises HandbookError or EmbeddingError,
        and then the old index is still the one in use."""
        with self._lock:
            return self._build(documents, "posted").summary()

    def status(self) -> dict:
        built = self._built
        if built is None:
            return {"indexed": False, "documents": 0, "chunks": 0, "generation": 0, "built_at": None, "origin": None}
        return built.summary()

    def _build_first(self) -> _Built:
        """The first search: records-service's set, else the repo folder. Only a failure of the
        records set is a fallback; an embedding failure of the repo folder raises, as before."""
        with self._lock:
            if self._built is None:
                documents = self._source.fetch() if self._source else None
                if documents:
                    try:
                        self._build(documents, "records")
                    except HandbookError:
                        logger.warning("handbook: records-service documents are not usable, the repo folder is used")
                if self._built is None:
                    self._build(load_documents(self._directory), "repo")
            return self._built

    def _build(self, documents: list[HandbookDocument], origin: str) -> _Built:
        chunks = parse_documents(documents, self._limits)  # every check passes before any embedding
        model_id = self._embedder.model_id or ""
        known = {
            s.text_sha256: s.vector
            for s in self._store.handbook_sections()
            if s.model_id == model_id
            and s.chunker == HANDBOOK_CHUNKER
            and len(s.vector) == self._settings.embedding_dimensions
        }
        vectors: dict[str, Vector] = {}
        pairs = []
        for chunk in chunks:
            text = f"{chunk.section}\n{chunk.text}"
            key = _text_hash(self._settings, _HANDBOOK_SCOPE, text)
            if key not in vectors:
                vectors[key] = known[key] if key in known else self._embedder.embed(text)
            pairs.append((chunk, vectors[key]))
        # Only now does anything change: the vectors of sections no longer in use are dropped.
        self._store.replace_handbook_sections(
            [StoredSection(key, model_id, HANDBOOK_CHUNKER, vector) for key, vector in vectors.items()]
        )
        generation = self._built.generation + 1 if self._built else 1
        built = _Built(pairs, len(documents), generation, datetime.now(UTC), origin)
        self._built = built
        return built
