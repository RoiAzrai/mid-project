"""Clean, searchable text from a clinic handbook PDF, in the markdown shape a markdown upload has.

The result is what ai-service reads for a .md file: a `---` header (doc_id, title, version), then
`## ` sections. This module is a pure function of its input: it logs nothing, calls no service and
keeps no file.

Steps: read each page's text lines (pdfminer), remove page furniture (repeated lines, page numbers),
put Hebrew back in logical order when the file stores it visually, find headings by font size, and
build the sections. A document without headings is cut into overlapping windows.
"""

from __future__ import annotations

import io
import logging
import re
import statistics
from dataclasses import dataclass

from pdfminer.high_level import extract_pages
from pdfminer.layout import LAParams, LTChar, LTTextContainer, LTTextLine
from pdfminer.pdfexceptions import PDFException
from pdfminer.psexceptions import PSException

# pdfminer warns "Could not get FontBBox" for fonts that have no bounding box. The warning is harmless
# here (the text is still read), so only its errors are kept. This is the pdfminer logger alone.
logging.getLogger("pdfminer").setLevel(logging.ERROR)

# The browser sees these messages, so they are fixed Hebrew text.
SCANNED_MESSAGE = "לא ניתן לקרוא טקסט מהקובץ. ייתכן שהוא סריקה (תמונה). יש להעלות PDF עם טקסט שאפשר לסמן."
NOT_PDF_MESSAGE = "הקובץ אינו PDF תקין."
TOO_MANY_PAGES_MESSAGE = "המסמך ארוך מדי: מותר עד {max} עמודים."

# Limits. They are not settings yet: a change to them is a change to the handbook contract.
MAX_PAGES = 30
SCANNED_MIN_CHARS = 50  # non-space characters; less than this is a scan or an image-only file
SECTION_MAX_CHARS = 4000  # ai-service rejects a section body longer than this
WINDOW_CHARS = 3000
WINDOW_OVERLAP = 300
PREFACE_MIN_CHARS = 300  # text before the first heading is kept as "פתיח" only if this long
HEADING_RATIO = 1.25  # a line this many times the median body font size is a heading (or the title)
PARAGRAPH_GAP_RATIO = 1.9  # a gap between line tops above this many font sizes starts a paragraph
REPEAT_MAX_CHARS = 80  # only short lines can be repeated page furniture

HEBREW_RE = re.compile(r"[֐-׿]")
HEBREW_RUN_RE = re.compile(r"[֐-׿]+")
# Runs of one script: Hebrew letters; a Latin/digit run with inner - . _ / : kept together (HB-004,
# 09.12.2026); whitespace; any other characters.
LOGICAL_RUN_RE = re.compile(r"[֐-׿]+|[A-Za-z0-9]+(?:[-._/:][A-Za-z0-9]+)*|\s+|[^֐-׿A-Za-z0-9\s]+")
FINAL_LETTERS = frozenset("ךםןףץ")
MIRROR = str.maketrans("()[]{}<>", ")(][}{><")
PAGE_NUMBER_RE = re.compile(r"^(?:[A-Za-z0-9._-]+\s*·\s*)?\d+\s*/\s*\d+$")  # "3 / 5", "doc-id · 3 / 5"
BARE_NUMBER_RE = re.compile(r"^\d+$")  # "3": a page number only at the top or bottom of a page


class ScannedPdfError(ValueError):
    """The file has no usable text: a scan or an image-only PDF. str() is the browser message."""


class NotPdfError(ValueError):
    """The bytes are not a readable PDF."""


class TooManyPagesError(ValueError):
    """The PDF has more pages than the limit."""


@dataclass(frozen=True)
class PdfLine:
    page: int
    top: float  # y of the line's top edge; a larger value is higher on the page
    x: float
    size: float  # the largest font size of the line's characters
    text: str


@dataclass
class Block:
    heading: bool
    text: str
    page: int
    top: float
    size: float


@dataclass
class Section:
    heading: str
    paragraphs: list[str]


def check_page_count(pages: int, max_pages: int = MAX_PAGES) -> None:
    if pages > max_pages:
        raise TooManyPagesError(TOO_MANY_PAGES_MESSAGE.format(max=max_pages))


def read_lines(data: bytes, max_pages: int = MAX_PAGES) -> list[PdfLine]:
    """The text lines of every page, each page sorted top to bottom, then left to right."""
    lines: list[PdfLine] = []
    try:
        for number, page in enumerate(extract_pages(io.BytesIO(data), laparams=LAParams()), start=1):
            check_page_count(number, max_pages)
            lines.extend(_page_lines(number, page))
    except (PDFException, PSException) as error:
        raise NotPdfError(NOT_PDF_MESSAGE) from error
    return lines


def _page_lines(number: int, page) -> list[PdfLine]:
    found: list[PdfLine] = []
    for element in page:
        if not isinstance(element, LTTextContainer):
            continue
        for line in element:
            if not isinstance(line, LTTextLine):
                continue
            chars = [char for char in line if isinstance(char, LTChar)]
            text = " ".join(line.get_text().split())
            if chars and text:
                found.append(PdfLine(number, line.y1, line.x0, max(c.size for c in chars), text))
    found.sort(key=lambda item: (-round(item.top), item.x))
    return found


def median_size(lines: list[PdfLine]) -> float:
    return statistics.median(line.size for line in lines)


def _digits_as_one(text: str) -> str:
    return re.sub(r"\d+", "#", text).strip()


def remove_page_furniture(lines: list[PdfLine]) -> list[PdfLine]:
    """Drop repeated header and footer lines, and page-number lines."""
    body_size = median_size(lines) * HEADING_RATIO
    pages_by_text: dict[str, set[int]] = {}
    for line in lines:
        if len(line.text) <= REPEAT_MAX_CHARS and line.size < body_size:
            pages_by_text.setdefault(_digits_as_one(line.text), set()).add(line.page)
    repeated = {text for text, pages in pages_by_text.items() if len(pages) >= 2}

    edges: set[int] = set()  # indexes of the first and last line of each page
    for index, line in enumerate(lines):
        if index == 0 or lines[index - 1].page != line.page:
            edges.add(index)
        if index + 1 == len(lines) or lines[index + 1].page != line.page:
            edges.add(index)

    kept: list[PdfLine] = []
    for index, line in enumerate(lines):
        if PAGE_NUMBER_RE.match(line.text):
            continue
        if BARE_NUMBER_RE.match(line.text) and index in edges:
            continue
        if line.size < body_size and _digits_as_one(line.text) in repeated and len(line.text) <= REPEAT_MAX_CHARS:
            continue
        kept.append(line)
    return kept


def is_visual(lines: list[PdfLine]) -> bool:
    """True when the Hebrew is stored in visual order: words start with a final letter more often than
    they end with one (in logical Hebrew, final letters end words)."""
    starts = ends = 0
    for line in lines:
        for token in line.text.split():
            for run in HEBREW_RUN_RE.findall(token):
                starts += run[0] in FINAL_LETTERS
                ends += run[-1] in FINAL_LETTERS
    return starts > ends


def visual_to_logical(text: str) -> str:
    """One line from visual to logical order. A line without Hebrew is returned unchanged.

    The runs of the line (Hebrew words, Latin/digit runs, spaces, punctuation) are put in reverse order,
    the letters of each Hebrew run are reversed, and brackets are mirrored. Latin and digit runs keep
    their own order, so "ב-24 שעות" and "ל-HB-004" come out right, and "1." (stored as ".1") too.
    """
    if not HEBREW_RE.search(text):
        return text
    parts = []
    for run in reversed(LOGICAL_RUN_RE.findall(text)):
        if HEBREW_RE.search(run):
            parts.append(run[::-1])
        else:
            parts.append(run.translate(MIRROR))
    return "".join(parts)


def _blocks(lines: list[PdfLine], body_size: float) -> list[Block]:
    """Join the lines of one paragraph (or one heading) with a space. A new block starts at a new
    heading, at a new page, and at a gap that is larger than a wrapped line."""
    blocks: list[Block] = []
    previous: PdfLine | None = None
    for line in lines:
        heading = line.size >= body_size
        if blocks and previous is not None:
            same_page = previous.page == line.page
            gap = previous.top - line.top
            joins = same_page and blocks[-1].heading == heading and gap <= PARAGRAPH_GAP_RATIO * previous.size
            if joins:
                blocks[-1].text = f"{blocks[-1].text} {line.text}"
                previous = line
                continue
        blocks.append(Block(heading, line.text, line.page, line.top, line.size))
        previous = line
    return blocks


def windows(text: str, size: int = WINDOW_CHARS, overlap: int = WINDOW_OVERLAP) -> list[str]:
    """Overlapping pieces of about `size` characters, cut at a space near the end of each piece."""
    if len(text) <= size:
        return [text]
    pieces: list[str] = []
    start = 0
    while True:
        end = min(start + size, len(text))
        if end < len(text):
            cut = text.rfind(" ", start + size - 200, end)
            if cut > start:
                end = cut
        pieces.append(text[start:end].strip())
        if end >= len(text):
            return pieces
        start = end - overlap


def _hard_split(text: str, limit: int) -> list[str]:
    pieces: list[str] = []
    while len(text) > limit:
        cut = text.rfind(" ", 0, limit)
        if cut <= 0:
            cut = limit
        pieces.append(text[:cut].rstrip())
        text = text[cut:].lstrip()
    pieces.append(text)
    return pieces


def split_long_section(heading: str, paragraphs: list[str], limit: int = SECTION_MAX_CHARS) -> list[Section]:
    """A section whose body is longer than `limit` becomes "<heading>", then "<heading> (המשך)" parts."""
    pieces: list[str] = []
    for paragraph in paragraphs:
        pieces.extend(_hard_split(paragraph, limit))
    parts: list[list[str]] = [[]]
    size = 0
    for piece in pieces:
        extra = len(piece) + (2 if parts[-1] else 0)  # the body is the paragraphs joined by a blank line
        if parts[-1] and size + extra > limit:
            parts.append([])
            size, extra = 0, len(piece)
        parts[-1].append(piece)
        size += extra
    names = [heading] + [f"{heading} (המשך)"] * (len(parts) - 1)
    return [Section(name, part) for name, part in zip(names, parts)]


def build_sections(lines: list[PdfLine]) -> list[Section]:
    """The sections of the lines (page furniture removed, title removed, Hebrew already logical)."""
    body_size = median_size(lines) * HEADING_RATIO
    blocks = _blocks(lines, body_size)
    preface: list[str] = []
    sections: list[Section] = []
    for block in blocks:
        if block.heading:
            sections.append(Section(block.text, []))
        elif sections:
            sections[-1].paragraphs.append(block.text)
        else:
            preface.append(block.text)
    if not sections:
        return []
    kept: list[Section] = []
    if len("\n\n".join(preface)) >= PREFACE_MIN_CHARS:
        kept.append(Section("פתיח", preface))
    for section in sections:
        if section.paragraphs:
            kept.extend(split_long_section(section.heading, section.paragraphs))
    return kept


def fallback_sections(lines: list[PdfLine]) -> list[Section]:
    """No usable heading: the text in windows named חלק 1, חלק 2, ..."""
    text = "\n\n".join(block.text for block in _blocks(lines, body_size=float("inf")))
    return [Section(f"חלק {number}", [piece]) for number, piece in enumerate(windows(text), start=1)]


def title_from_lines(lines: list[PdfLine], body_size: float) -> tuple[str, list[PdfLine]]:
    """The title is the largest text on page 1 (every line at that size), if it is larger than body text."""
    first_page = [line for line in lines if line.page == 1]
    if not first_page:
        return "", lines
    largest = max(line.size for line in first_page)
    if largest < body_size:
        return "", lines
    title_lines = [line for line in first_page if line.size == largest]
    rest = [line for line in lines if line.size != largest or line.page != 1]
    return " ".join(line.text for line in title_lines), rest


def to_markdown(doc_id: str, title: str, version: str, sections: list[Section]) -> str:
    header = f"---\ndoc_id: {doc_id}\ntitle: {title}\nversion: {version}\n---"
    body = "\n\n".join(f"## {s.heading}\n\n" + "\n\n".join(s.paragraphs) for s in sections)
    return f"{header}\n\n{body}\n"


def extract_clinic_pdf(data: bytes, doc_id: str, title: str, version: str, max_pages: int = MAX_PAGES) -> str:
    """The markdown for one clinic handbook PDF. Raises ScannedPdfError, NotPdfError or TooManyPagesError."""
    lines = read_lines(data, max_pages)
    if sum(len("".join(line.text.split())) for line in lines) < SCANNED_MIN_CHARS:
        raise ScannedPdfError(SCANNED_MESSAGE)
    lines = remove_page_furniture(lines)
    if not lines:
        raise ScannedPdfError(SCANNED_MESSAGE)
    if is_visual(lines):
        lines = [PdfLine(line.page, line.top, line.x, line.size, visual_to_logical(line.text)) for line in lines]
    extracted_title, lines = title_from_lines(lines, median_size(lines) * HEADING_RATIO)
    title = " ".join(title.split()) or " ".join(extracted_title.split())
    if not title:
        raise ValueError("the document has no title")
    sections = build_sections(lines)
    if not sections:
        sections = fallback_sections(lines)
    return to_markdown(doc_id, title, " ".join(version.split()), sections)
