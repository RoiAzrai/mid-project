"""The clinic handbook: the Markdown files in handbook/, one chunk per `##` section."""

import re
from pathlib import Path
from typing import Annotated

from pydantic import BaseModel, ConfigDict, Field

HANDBOOK_DIR = Path(__file__).parent / "handbook"

# The limits records-service puts on a handbook source in a saved brief.
Name = Annotated[str, Field(min_length=1, max_length=200)]


class _Header(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    doc_id: Name
    title: Name
    version: str = Field(min_length=1, max_length=20)


class HandbookChunk(_Header):
    chunk_id: str
    section: Name
    text: str = Field(min_length=1)


def load_handbook(directory: Path = HANDBOOK_DIR) -> list[HandbookChunk]:
    """Every section of every document. A malformed or missing handbook raises ValueError."""
    chunks: list[HandbookChunk] = []
    seen: set[str] = set()
    for path in sorted(directory.glob("*.md")):
        document = _load_document(path)
        doc_id = document[0].doc_id
        if doc_id in seen:
            raise ValueError(f"{path.name}: doc_id {doc_id} is used twice")
        seen.add(doc_id)
        chunks += document
    if not chunks:
        raise ValueError("the handbook has no documents")
    return chunks


def _load_document(path: Path) -> list[HandbookChunk]:
    """A `---` header of `key: value` lines, then nothing but `##` sections."""
    lines = path.read_text(encoding="utf-8").splitlines()
    if lines[:1] != ["---"] or "---" not in lines[1:]:
        raise ValueError(f"{path.name}: no header")
    end = lines.index("---", 1)
    header = _Header(**dict(line.split(": ", 1) for line in lines[1:end]))
    preamble, *sections = re.split(r"(?m)^## ", "\n".join(lines[end + 1 :]))
    if preamble.strip() or not sections:
        raise ValueError(f"{path.name}: the text must be in `##` sections")
    chunks = []
    for number, section in enumerate(sections, 1):
        name, _, text = section.partition("\n")
        chunks.append(
            HandbookChunk(
                **header.model_dump(),
                chunk_id=f"{header.doc_id}#{number}",
                section=name.strip(),
                text=text.strip(),
            )
        )
    return chunks
