"""The two RAG collections, in memory: patient_records and clinic_handbook. Nothing here logs.

Patient chunks are kept per patient and a search reads one patient's chunks only, so it cannot
return another's. Access is not checked here: the caller syncs with notes it got from
records-service with the therapist's own token.
"""

import math
import re
from collections.abc import Iterable
from dataclasses import dataclass, field
from pathlib import Path
from typing import Generic, TypeVar

from config import Settings
from embedder import Embedder
from handbook_loader import HANDBOOK_DIR, HandbookChunk, load_handbook
from records_client import Note

# PDFs are not indexed, and a note of the other types only once it is approved.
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
class Hit(Generic[Chunk]):
    chunk: Chunk
    score: float


@dataclass(frozen=True)
class _IndexedNote:
    updated_at: str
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
    top_k: int,
) -> list[Hit[Chunk]]:
    """At most `top_k` chunks over all the queries together, each by its best query, best first."""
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
            if note.type not in INDEXED_TYPES or note.status != "approved":
                continue
            indexed = old.get(note.note_id)
            if indexed is None or indexed.updated_at != note.updated_at:
                indexed = self._index(patient_id, note)
            new[note.note_id] = indexed
        self._patients[patient_id] = new

    def search(self, patient_id: str, queries: list[str]) -> list[Hit[RecordChunk]]:
        notes = self._patients.get(patient_id, {})
        return _search(
            (pair for note in notes.values() for pair in note.chunks),
            queries,
            self._embedder,
            self._settings.rag_min_similarity,
            self._settings.rag_records_top_k,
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
        return _IndexedNote(note.updated_at, [(c, self._embedder.embed(c.text)) for c in chunks])


class HandbookIndex:
    def __init__(self, settings: Settings, embedder: Embedder, directory: Path = HANDBOOK_DIR):
        self._settings = settings
        self._embedder = embedder
        self._directory = directory
        self._chunks: list[tuple[HandbookChunk, Vector]] | None = None

    def search(self, queries: list[str]) -> list[Hit[HandbookChunk]]:
        if self._chunks is None:  # embedded on first use; a failure leaves it for the next
            self._chunks = [
                (chunk, self._embedder.embed(f"{chunk.section}\n{chunk.text}"))
                for chunk in load_handbook(self._directory)
            ]
        return _search(
            self._chunks,
            queries,
            self._embedder,
            self._settings.rag_min_similarity,
            self._settings.rag_handbook_top_k,
        )
