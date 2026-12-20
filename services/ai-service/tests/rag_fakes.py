"""A fake embedder and synthetic notes for the index tests. All content is fictional."""

from records_client import Note

SLEEP = "שינה"
WORK = "עבודה"


class FakeEmbedder:
    """The vector of the first marker found in the text; any other text is orthogonal to them all."""

    model_id = "fake.embedding-model-v1"

    def __init__(self, vectors: dict[str, list[float]] | None = None):
        self.vectors = vectors or {SLEEP: [1, 0, 0], WORK: [0, 1, 0]}
        self.calls: list[str] = []
        self.error: Exception | None = None

    def embed(self, text: str) -> list[float]:
        self.calls.append(text)
        if self.error:
            raise self.error
        return next((v for marker, v in self.vectors.items() if marker in text), [0, 0, 1])


def note(number: int = 1, text: str | None = SLEEP, **fields) -> Note:
    values = {
        "note_id": f"20261201T070000000000Z-{number:016x}",
        "type": "written",
        "status": "approved",
        "text": text,
        "homework": None,
        "created_at": "2026-12-01T07:00:00Z",
        "updated_at": "2026-12-01T07:00:00Z",
    }
    return Note(**{**values, **fields})
