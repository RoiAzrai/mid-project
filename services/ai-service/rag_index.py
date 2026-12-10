"""The two RAG collections, in memory: patient_records and clinic_handbook. Nothing here logs.

Patient chunks are kept per patient and a search reads one patient's chunks only, so it cannot
return another's. Access is not checked here: the caller syncs with notes it got from
records-service with the therapist's own token.
"""

import hashlib
import logging
import math
import re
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

logger = logging.getLogger(__name__)

# PDFs are not indexed, nor a note saved from a brief, and a note of the other types only once it
# is approved.
INDEXED_TYPES = ("written", "audio")
HOMEWORK_LABEL = "משימות בית:"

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
    updated_at: str
    note: RecordNote
    chunks: list[tuple[RecordChunk, Vector]]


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


def _cosine(a: Vector, b: Vector) -> float:
    norms = math.hypot(*a) * math.hypot(*b)
    return sum(x * y for x, y in zip(a, b, strict=True)) / norms if norms else 0.0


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
    hits = [Hit(chunk, max(_cosine(q, vector) for q in vectors)) for chunk, vector in chunks]
    hits = [hit for hit in hits if hit.score >= min_similarity]
    return sorted(hits, key=lambda hit: hit.score, reverse=True)[:top_k]


class PatientRecordsIndex:
    def __init__(self, settings: Settings, embedder: Embedder):
        self._settings = settings
        self._embedder = embedder
        self._patients: dict[str, dict[str, _IndexedNote]] = {}

    def sync(self, patient_id: str, notes: list[Note]) -> None:
        """Makes the patient's chunks match `notes`, which are all of that patient's notes.

        Only a new or changed note is embedded. The result replaces the old one at the end, so a
        failure changes nothing.
        """
        old = self._patients.get(patient_id, {})
        new = {}
        for note in notes:
            if note.type not in INDEXED_TYPES or note.status != "approved" or note.from_brief:
                continue
            indexed = old.get(note.note_id)
            if indexed is None or indexed.updated_at != note.updated_at:
                indexed = self._index(patient_id, note)
            new[note.note_id] = indexed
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
        return _search(
            (
                pair
                for note_id, note in notes.items()
                if note_id not in skip
                for pair in note.chunks
            ),
            queries,
            self._embedder,
            self._settings.rag_min_similarity,
            None,
        )

    def _index(self, patient_id: str, note: Note) -> _IndexedNote:
        homework = f"{HOMEWORK_LABEL}\n{note.homework.strip()}" if note.homework else ""
        text = "\n\n".join(part for part in ((note.text or "").strip(), homework) if part)
        pieces = (
            _split(text, self._settings.rag_chunk_chars, self._settings.rag_chunk_overlap_chars)
            if text
            else []
        )
        chunks = [
            RecordChunk(f"{note.note_id}#{number}", patient_id, note.note_id, note.created_at, piece)
            for number, piece in enumerate(pieces, 1)
        ]
        return _IndexedNote(
            note.updated_at,
            RecordNote(note.note_id, note.created_at, text),
            [(c, self._embedder.embed(c.text)) for c in chunks],
        )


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
    The vector of a section is kept by its text, so an unchanged section is not embedded again.
    """

    def __init__(
        self,
        settings: Settings,
        embedder: Embedder,
        directory: Path = HANDBOOK_DIR,
        source: HandbookSource | None = None,
    ):
        self._settings = settings
        self._embedder = embedder
        self._directory = directory
        self._source = source
        self._limits = Limits(
            max_file_bytes=settings.handbook_max_file_bytes,
            max_files=settings.handbook_max_files,
            max_chunks=settings.handbook_max_chunks,
            max_section_chars=settings.handbook_max_section_chars,
        )
        self._built: _Built | None = None
        self._vectors: dict[str, Vector] = {}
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
        vectors: dict[str, Vector] = {}
        pairs = []
        for chunk in chunks:
            text = f"{chunk.section}\n{chunk.text}"
            key = hashlib.sha256(text.encode("utf-8")).hexdigest()
            if key not in vectors:
                vectors[key] = self._vectors[key] if key in self._vectors else self._embedder.embed(text)
            pairs.append((chunk, vectors[key]))
        # Only now does anything change: the vectors of sections no longer in use are dropped.
        self._vectors = vectors
        generation = self._built.generation + 1 if self._built else 1
        built = _Built(pairs, len(documents), generation, datetime.now(UTC), origin)
        self._built = built
        return built
