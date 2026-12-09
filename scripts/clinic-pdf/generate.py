"""Generate designed A4 RTL PDFs from clinic handbook markdown files.

Local only: no network, no AWS, no uploads. Chromium is started as a subprocess
to print the filled HTML template to PDF.

Usage (from anywhere):  python scripts/clinic-pdf/generate.py
Input:   services/ai-service/handbook/*.md
Output:  scripts/clinic-pdf/out/<doc_id>.pdf
"""

from __future__ import annotations

import glob
import html
import os
import re
import shutil
import subprocess
import sys
from datetime import date
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[1]
HANDBOOK_DIR = REPO / "services" / "ai-service" / "handbook"
OUT_DIR = HERE / "out"
TEMPLATE = HERE / "template.html"
FONT = HERE / "fonts" / "Heebo-Variable.ttf"

MIN_FONT_BYTES = 50_000
CHROME_TIMEOUT_S = 120
DOC_ID_RE = re.compile(r"^[A-Za-z0-9_-]+$")
BULLET_RE = re.compile(r"^-\s+(.*)$")
ORDERED_RE = re.compile(r"^\d+\.\s+(.*)$")
SEPARATOR_CELL_RE = re.compile(r":?-{2,}:?")


def esc(text: str) -> str:
    return html.escape(text, quote=True)


def parse_front_matter(text: str) -> tuple[dict[str, str], str]:
    """Split a '---' delimited header (doc_id, title, version) from the body."""
    lines = text.splitlines()
    if not lines or lines[0].strip() != "---":
        raise ValueError("missing front matter")
    end = next((i for i in range(1, len(lines)) if lines[i].strip() == "---"), None)
    if end is None:
        raise ValueError("unterminated front matter")
    meta: dict[str, str] = {}
    for line in lines[1:end]:
        key, sep, value = line.partition(":")
        if sep:
            meta[key.strip()] = value.strip()
    return meta, "\n".join(lines[end + 1 :])


def split_sections(body: str) -> tuple[list[str], list[tuple[str, list[str]]]]:
    """Return (lines before the first '## ' heading, [(heading, body lines), ...])."""
    preamble: list[str] = []
    sections: list[tuple[str, list[str]]] = []
    current = preamble
    for line in body.splitlines():
        if line.startswith("## "):
            sections.append((line[3:].strip(), []))
            current = sections[-1][1]
        else:
            current.append(line)
    return preamble, sections


def render_table(rows: list[str]) -> str:
    cells = [[c.strip() for c in r.strip().strip("|").split("|")] for r in rows]
    header, body = cells[0], [r for r in cells[1:] if not all(SEPARATOR_CELL_RE.fullmatch(c) for c in r)]
    thead = "".join(f"<th>{esc(c)}</th>" for c in header)
    tbody = "".join("<tr>" + "".join(f"<td>{esc(c)}</td>" for c in r) + "</tr>" for r in body)
    return f"<table><thead><tr>{thead}</tr></thead><tbody>{tbody}</tbody></table>"


def render_blocks(lines: list[str]) -> str:
    """Convert one section's markdown lines to HTML blocks."""
    out: list[str] = []
    i, n = 0, len(lines)
    while i < n:
        line = lines[i].strip()
        if not line:
            i += 1
        elif line.startswith("|"):
            rows: list[str] = []
            while i < n and lines[i].strip().startswith("|"):
                rows.append(lines[i].strip())
                i += 1
            out.append(render_table(rows))
        elif line.startswith(">"):
            parts: list[str] = []
            while i < n and lines[i].strip().startswith(">"):
                parts.append(lines[i].strip()[1:].strip())
                i += 1
            text = " ".join(p for p in parts if p)
            out.append(f'<div class="callout"><strong>חשוב: </strong>{esc(text)}</div>')
        elif BULLET_RE.match(line) or ORDERED_RE.match(line):
            ordered = ORDERED_RE.match(line) is not None
            pattern = ORDERED_RE if ordered else BULLET_RE
            items: list[str] = []
            while i < n:
                current = lines[i].strip()
                if not current:
                    break
                marker = pattern.match(current)
                if marker:
                    items.append(marker.group(1).strip())
                elif BULLET_RE.match(current) or ORDERED_RE.match(current) or current.startswith(("|", ">")):
                    break
                else:
                    items[-1] = f"{items[-1]} {current}"  # continuation line
                i += 1
            tag = "ol" if ordered else "ul"
            out.append(f"<{tag}>" + "".join(f"<li>{esc(t)}</li>" for t in items) + f"</{tag}>")
        else:
            parts = []
            while i < n:
                current = lines[i].strip()
                if not current or current.startswith(("|", ">")) or BULLET_RE.match(current) or ORDERED_RE.match(current):
                    break
                parts.append(current)
                i += 1
            out.append(f"<p>{esc(' '.join(parts))}</p>")
    return "\n".join(out)


def markdown_to_sections_html(body: str) -> str:
    preamble, sections = split_sections(body)
    parts = [render_blocks(preamble)]
    for number, (heading, lines) in enumerate(sections, start=1):
        parts.append(
            f'<section><h2><span class="n">{number}.</span> {esc(heading)}</h2>\n'
            f"{render_blocks(lines)}</section>"
        )
    return "\n".join(p for p in parts if p)


def build_html(meta: dict[str, str], body: str) -> str:
    template = TEMPLATE.read_text(encoding="utf-8")
    values = {
        "TITLE": esc(meta["title"]),
        "DOC_ID": esc(meta["doc_id"]),
        "VERSION": esc(meta["version"]),
        "UPLOAD_DATE": date.today().strftime("%d.%m.%Y"),
    }
    for key, value in values.items():
        template = template.replace("{{" + key + "}}", value)
    # Filled last so that text from the body is never re-scanned for placeholders.
    return template.replace("{{SECTIONS}}", markdown_to_sections_html(body))


def find_chrome() -> str:
    env_path = os.environ.get("CHROME_PATH")
    if env_path:
        if not (Path(env_path).is_file() and os.access(env_path, os.X_OK)):
            raise SystemExit(f"CHROME_PATH is set but is not an executable file: {env_path}")
        return env_path
    candidates = glob.glob(os.path.expanduser("~/.cache/ms-playwright/chromium-*/chrome-linux64/chrome"))
    if candidates:
        return max(candidates, key=lambda p: int(re.search(r"chromium-(\d+)", p).group(1)))
    for name in ("google-chrome", "chromium"):
        found = shutil.which(name)
        if found:
            return found
    raise SystemExit(
        "Chromium not found. Set CHROME_PATH, install Playwright Chromium, "
        "or put google-chrome / chromium on PATH."
    )


def print_pdf(chrome: str, html_path: Path, pdf_path: Path) -> None:
    pdf_path.unlink(missing_ok=True)  # generated output only; avoids mistaking a stale PDF for a new one
    cmd = [
        chrome,
        "--headless",
        "--no-sandbox",
        "--disable-gpu",
        "--no-pdf-header-footer",
        f"--print-to-pdf={pdf_path}",
        html_path.as_uri(),
    ]
    try:
        proc = subprocess.run(cmd, capture_output=True, text=True, timeout=CHROME_TIMEOUT_S)
    except subprocess.TimeoutExpired as exc:
        raise RuntimeError(f"Chromium timed out after {CHROME_TIMEOUT_S}s") from exc
    if proc.returncode != 0:
        raise RuntimeError(f"Chromium exited {proc.returncode}: {proc.stderr[-500:]}")
    if not pdf_path.exists() or pdf_path.stat().st_size == 0:
        raise RuntimeError("Chromium finished but no PDF was written")


def main() -> int:
    if not FONT.exists() or FONT.stat().st_size < MIN_FONT_BYTES:
        raise SystemExit(f"Font missing or too small (expected > {MIN_FONT_BYTES} bytes): {FONT}")
    chrome = find_chrome()
    OUT_DIR.mkdir(exist_ok=True)
    # The template's @font-face url is relative (fonts/...), so the font sits next to the temp HTML.
    (OUT_DIR / "fonts").mkdir(exist_ok=True)
    shutil.copyfile(FONT, OUT_DIR / "fonts" / FONT.name)

    files = sorted(HANDBOOK_DIR.glob("*.md"))
    if not files:
        raise SystemExit(f"No handbook files in {HANDBOOK_DIR}")

    failures = 0
    for md in files:
        try:
            meta, body = parse_front_matter(md.read_text(encoding="utf-8"))
            for key in ("title", "version"):
                if not meta.get(key):
                    raise ValueError(f"header is missing '{key}'")
            meta.setdefault("doc_id", md.stem)
            if not DOC_ID_RE.match(meta["doc_id"]):
                raise ValueError(f"unsafe doc_id: {meta['doc_id']!r}")
            doc_id = meta["doc_id"]
            html_path = OUT_DIR / f"{doc_id}.html"
            html_path.write_text(build_html(meta, body), encoding="utf-8")
            pdf_path = OUT_DIR / f"{doc_id}.pdf"
            print_pdf(chrome, html_path, pdf_path)
            print(f"{md.name} -> {pdf_path} ({pdf_path.stat().st_size / 1024:.1f} KB)")
        except (ValueError, RuntimeError, OSError) as exc:
            failures += 1
            print(f"FAILED {md.name}: {exc}", file=sys.stderr)
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
