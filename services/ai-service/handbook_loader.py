"""The clinic handbook: documents as text, one chunk per `##` section. Nothing here logs.

A document starts with a `---` header of `doc_id`, `title` and `version`. A document without one
gets its header from the caller's `title` and `version`, and its `doc_id` is its file name without
the extension. Both kinds need at least one `##` section and nothing before the first one.
"""

import re
from dataclasses import dataclass
from pathlib import Path
from typing import Annotated

from pydantic import BaseModel, ConfigDict, Field, ValidationError, field_validator

HANDBOOK_DIR = Path(__file__).parent / "handbook"
EXTENSIONS = (".md", ".txt")
# A name is a file name: no folder part and no control characters.
NAME = re.compile(r"[^/\\\x00-\x1f]{1,96}\.(md|txt)")

# The fixed Hebrew messages. A caller gets one of these and never the text of a document.
NO_DOCUMENTS = "אין מסמכים בנוהלי המרפאה."
TOO_MANY_FILES = "יש יותר מסמכים ממה שמותר."
TOO_MANY_CHUNKS = "יש יותר סעיפים ממה שמותר בכל הנוהלים יחד."
FILE_TOO_LARGE = "המסמך גדול מדי."
BAD_HEADER = "הכותרת של המסמך לא תקינה: נדרשים מזהה, כותרת וגרסה."
NO_HEADER_FIELDS = "מסמך בלי כותרת חייב לכלול שם, כותרת וגרסה."
NO_SECTION = "המסמך חייב להכיל לפחות סעיף אחד. כל סעיף מתחיל בשורה שמתחילה ב-\"## \" ואחריה שם הסעיף."
TEXT_OUTSIDE_SECTIONS = "יש טקסט לפני הסעיף הראשון. כל התוכן צריך להיות בתוך סעיף."
EMPTY_SECTION = "יש סעיף בלי שם או בלי תוכן."
SECTION_TOO_LONG = "סעיף ארוך מדי. אפשר לפצל אותו לכמה סעיפים."
SECTION_NAME_TOO_LONG = "שם הסעיף ארוך מדי."
DUPLICATE_DOC_ID = "שני מסמכים נושאים את אותו מזהה."

Name = Annotated[str, Field(min_length=1, max_length=200)]


class HandbookError(ValueError):
    """A set of documents that cannot be indexed. `str(error)` is one of the fixed messages above."""


@dataclass(frozen=True)
class Limits:
    """The same numbers as the handbook settings; the defaults are for the repo folder and tests."""

    max_file_bytes: int = 200 * 1024
    max_files: int = 20
    max_chunks: int = 400
    max_section_chars: int = 4000


class HandbookDocument(BaseModel):
    """One document as its caller sent it. `title` and `version` are needed without a header."""

    model_config = ConfigDict(extra="forbid", frozen=True)

    name: str
    text: str
    title: Name | None = None
    version: str | None = Field(None, min_length=1, max_length=20)

    @field_validator("name")
    @classmethod
    def check_name(cls, value: str) -> str:
        if not NAME.fullmatch(value):
            raise ValueError("name")
        return value


class _Header(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    doc_id: Name
    title: Name
    version: str = Field(min_length=1, max_length=20)


class HandbookChunk(_Header):
    chunk_id: str
    section: Name
    text: str = Field(min_length=1)


def load_documents(directory: Path = HANDBOOK_DIR) -> list[HandbookDocument]:
    """The `.md` and `.txt` files of the folder, by name. A file that cannot be read raises."""
    paths = sorted(p for p in directory.iterdir() if p.is_file() and p.suffix in EXTENSIONS)
    return [HandbookDocument(name=p.name, text=p.read_text(encoding="utf-8")) for p in paths]


def load_handbook(directory: Path = HANDBOOK_DIR, limits: Limits = Limits()) -> list[HandbookChunk]:
    """Every section of every document in the folder. A malformed handbook raises HandbookError."""
    return parse_documents(load_documents(directory), limits)


def parse_documents(documents: list[HandbookDocument], limits: Limits) -> list[HandbookChunk]:
    """Every section of the set, or HandbookError. Nothing is embedded before this passes."""
    if not documents:
        raise HandbookError(NO_DOCUMENTS)
    if len(documents) > limits.max_files:
        raise HandbookError(TOO_MANY_FILES)
    chunks: list[HandbookChunk] = []
    seen: set[str] = set()
    for document in documents:
        parsed = _parse(document, limits)
        doc_id = parsed[0].doc_id
        if doc_id in seen:
            raise HandbookError(DUPLICATE_DOC_ID)
        seen.add(doc_id)
        chunks += parsed
    if len(chunks) > limits.max_chunks:
        raise HandbookError(TOO_MANY_CHUNKS)
    return chunks


def _parse(document: HandbookDocument, limits: Limits) -> list[HandbookChunk]:
    if len(document.text.encode("utf-8")) > limits.max_file_bytes:
        raise HandbookError(FILE_TOO_LARGE)
    lines = document.text.splitlines()
    if lines[:1] == ["---"]:
        if "---" not in lines[1:]:
            raise HandbookError(BAD_HEADER)
        end = lines.index("---", 1)
        try:
            header = _Header(**dict(line.split(": ", 1) for line in lines[1:end]))
        except ValueError:  # a line without ": ", or a field that is not allowed or too long
            raise HandbookError(BAD_HEADER) from None
        body = "\n".join(lines[end + 1 :])
    else:
        if not document.title or not document.version:
            raise HandbookError(NO_HEADER_FIELDS)
        # The name is at most 96 characters and the title and version are checked by the model.
        header = _Header(
            doc_id=document.name.rsplit(".", 1)[0],
            title=document.title,
            version=document.version,
        )
        body = document.text
    preamble, *sections = re.split(r"(?m)^## ", body)
    if not sections:
        raise HandbookError(NO_SECTION)
    if preamble.strip():
        raise HandbookError(TEXT_OUTSIDE_SECTIONS)
    chunks = []
    for number, section in enumerate(sections, 1):
        name, _, text = section.partition("\n")
        text = text.strip()
        if not name.strip() or not text:
            raise HandbookError(EMPTY_SECTION)
        if len(text) > limits.max_section_chars:
            raise HandbookError(SECTION_TOO_LONG)
        try:
            chunks.append(
                HandbookChunk(
                    **header.model_dump(),
                    chunk_id=f"{header.doc_id}#{number}",
                    section=name.strip(),
                    text=text,
                )
            )
        except ValidationError:  # a section name longer than 200 characters
            raise HandbookError(SECTION_NAME_TOO_LONG) from None
    return chunks
