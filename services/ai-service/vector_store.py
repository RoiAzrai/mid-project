"""Where the RAG vectors are kept: one protocol, and the in-memory store that is today's behaviour.

A store holds vectors and what they are vectors of, never text: ids, the sha256 of the chunk text,
the embedding model id and a chunker fingerprint. The text comes from records-service on every
sync. Every method for patient chunks takes `patient_id`; there is none without it. Nothing here
logs.
"""

import math
from collections.abc import Collection
from dataclasses import dataclass, field
from typing import Protocol

from config import Settings

Vector = list[float]


@dataclass(frozen=True)
class StoredChunk:
    """A patient chunk's vector. No text: the hash says which text it was made from."""

    note_id: str
    chunk_no: int
    text_sha256: str
    model_id: str
    chunker: str
    vector: Vector = field(repr=False)


@dataclass(frozen=True)
class StoredSection:
    """A handbook section's vector, found again by the hash of its text."""

    text_sha256: str
    model_id: str
    chunker: str
    vector: Vector = field(repr=False)


@dataclass(frozen=True)
class Score:
    """How near one stored patient chunk is to the queries. The caller applies the threshold."""

    note_id: str
    chunk_no: int
    text_sha256: str
    score: float


def cosine(a: Vector, b: Vector) -> float:
    norms = math.hypot(*a) * math.hypot(*b)
    return sum(x * y for x, y in zip(a, b, strict=True)) / norms if norms else 0.0


class VectorStore(Protocol):
    # Collection patient_records. Always one patient.
    def patient_chunks(self, patient_id: str) -> list[StoredChunk]:
        """Every chunk stored for this patient."""

    def replace_patient_chunks(self, patient_id: str, chunks: list[StoredChunk]) -> None:
        """Makes the patient's stored chunks exactly `chunks`: the rest are dropped."""

    def score_patient_chunks(
        self, patient_id: str, queries: list[Vector], skip: Collection[str]
    ) -> list[Score]:
        """Each of this patient's chunks outside the notes in `skip`, by its best query."""

    # Collection clinic_handbook.
    def handbook_sections(self) -> list[StoredSection]:
        """Every stored handbook section."""

    def replace_handbook_sections(self, sections: list[StoredSection]) -> None:
        """Makes the stored sections exactly `sections`: the rest are dropped."""


class InMemoryVectorStore:
    def __init__(self) -> None:
        self._patients: dict[str, list[StoredChunk]] = {}
        self._handbook: list[StoredSection] = []

    def patient_chunks(self, patient_id: str) -> list[StoredChunk]:
        return list(self._patients.get(patient_id, ()))

    def replace_patient_chunks(self, patient_id: str, chunks: list[StoredChunk]) -> None:
        if chunks:
            self._patients[patient_id] = list(chunks)
        else:
            self._patients.pop(patient_id, None)

    def score_patient_chunks(
        self, patient_id: str, queries: list[Vector], skip: Collection[str]
    ) -> list[Score]:
        if not queries:
            return []
        return [
            Score(c.note_id, c.chunk_no, c.text_sha256, max(cosine(q, c.vector) for q in queries))
            for c in self._patients.get(patient_id, ())
            if c.note_id not in skip
        ]

    def handbook_sections(self) -> list[StoredSection]:
        return list(self._handbook)

    def replace_handbook_sections(self, sections: list[StoredSection]) -> None:
        self._handbook = list(sections)


def build_vector_store(settings: Settings) -> VectorStore:
    if settings.rag_store == "memory":
        return InMemoryVectorStore()
    raise RuntimeError("RAG_STORE=postgres is not built yet: use RAG_STORE=memory")
