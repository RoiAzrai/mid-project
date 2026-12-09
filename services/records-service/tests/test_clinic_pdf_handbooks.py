"""Integration: the PDFs made by scripts/clinic-pdf must come back as the markdown they were made from.

The PDFs are in scripts/clinic-pdf/out (git-ignored), so these tests skip when that folder is empty.
The source markdown is services/ai-service/handbook/<doc_id>.md. Nothing is loosened here: a failing
check is a failing extractor, not a test to relax.
"""

import re
from pathlib import Path

import pytest

from clinic_pdf_text import extract_clinic_pdf

REPO = Path(__file__).resolve().parents[3]
PDF_DIR = REPO / "scripts" / "clinic-pdf" / "out"
HANDBOOK_DIR = REPO / "services" / "ai-service" / "handbook"
PDFS = sorted(PDF_DIR.glob("*.pdf")) if PDF_DIR.is_dir() else []


def squash(text: str) -> str:
    return " ".join(text.split())


def split_md(text: str) -> tuple[dict[str, str], str]:
    """The header fields and the body of a handbook md file."""
    _, header, body = text.split("---\n", 2)
    fields = dict(line.split(": ", 1) for line in header.splitlines() if ": " in line)
    return fields, body


def md_sections(body: str) -> list[tuple[str, list[str]]]:
    """[(heading, [paragraph, ...]), ...] of the md body."""
    sections: list[tuple[str, list[str]]] = []
    for block in re.split(r"\n\s*\n", body.strip()):
        block = block.strip()
        if block.startswith("## "):
            sections.append((block[3:].strip(), []))
        elif sections and block:
            sections[-1][1].append(block)
    return sections


def extracted_sections(markdown: str) -> list[tuple[str, str]]:
    """[(heading, body text), ...] of the extracted markdown."""
    parts = re.split(r"^## ", markdown, flags=re.M)[1:]
    result = []
    for part in parts:
        heading, _, rest = part.partition("\n")
        result.append((heading.strip(), rest.strip()))
    return result


@pytest.mark.skipif(not PDFS, reason="no PDFs in scripts/clinic-pdf/out (run scripts/clinic-pdf/generate.py)")
@pytest.mark.parametrize("pdf", PDFS, ids=lambda path: path.stem)
def test_handbook_pdf_round_trips_to_its_markdown(pdf: Path):
    source_path = HANDBOOK_DIR / f"{pdf.stem}.md"
    assert source_path.exists(), f"no handbook md for {pdf.stem}"
    source_fields, source_body = split_md(source_path.read_text(encoding="utf-8"))
    # The handbook md has no inline markdown this comparison cannot reproduce.
    assert not re.search(r"\*\*|__|`", source_body)

    markdown = extract_clinic_pdf(pdf.read_bytes(), pdf.stem, "", source_fields["version"])
    fields, _ = split_md(markdown)
    assert squash(fields["title"]) == squash(source_fields["title"])  # the title came from the PDF
    extracted = extracted_sections(markdown)
    source = md_sections(source_body)
    flat_extracted = squash(markdown)

    # (a) the same number of sections
    assert len(extracted) == len(source)

    for heading, paragraphs in source:
        # (b) every heading of the md appears (the extracted one carries its number first)
        assert squash(heading) in squash(markdown), heading
        # (c) every paragraph of the md appears in the text, in order (Hebrew order, digits, punctuation)
        for paragraph in paragraphs:
            assert squash(paragraph) in flat_extracted, paragraph

    for heading, body in extracted:
        # (d) no section body is only a number
        assert not re.fullmatch(r"[\d\s./-]+", body), heading
        # (e) no brand line and no "doc_id · N / M" footer in the body
        body_lines = [squash(item) for item in body.splitlines()]
        assert "TheraBrief" not in body_lines
        assert not any(re.fullmatch(rf"{re.escape(pdf.stem)} · \d+ / \d+", item) for item in body_lines)
