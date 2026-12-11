"""Unit tests for clinic_pdf_text: each rule on its own, with lines built by hand (no PDF needed)."""

import pytest

from clinic_pdf_text import (
    SCANNED_MESSAGE,
    NotPdfError,
    PdfLine,
    ScannedPdfError,
    TooManyPagesError,
    build_sections,
    check_page_count,
    extract_clinic_pdf,
    fallback_sections,
    is_visual,
    remove_page_furniture,
    split_long_section,
    title_from_lines,
    visual_to_logical,
    windows,
)

# One blank A4 page with an empty content stream: a PDF with no text, like a scan.
BLANK_PDF = b"""%PDF-1.4
1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj
2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj
3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << >> >> endobj
4 0 obj << /Length 0 >> stream

endstream endobj
trailer << /Root 1 0 R >>
%%EOF
"""


def line(page: int, top: float, text: str, size: float = 11.0) -> PdfLine:
    return PdfLine(page=page, top=top, x=0.0, size=size, text=text)


# --- Hebrew order -------------------------------------------------------------------------------


def test_visual_order_is_detected_from_word_final_letters():
    assert is_visual([line(1, 800, "םולש םלוע")])  # שלום עולם stored left to right
    assert not is_visual([line(1, 800, "שלום עולם")])


def test_hebrew_only_line_is_reversed_word_by_word():
    assert visual_to_logical("ךמסמ ההזמ") == "מזהה מסמך"


def test_hebrew_with_digits_keeps_the_number_in_place():
    assert visual_to_logical("תועש 24-ב") == "ב-24 שעות"


def test_hebrew_with_latin_id_keeps_the_id_in_order():
    assert visual_to_logical("HB-004-ל") == "ל-HB-004"


def test_brackets_are_mirrored_around_hebrew():
    assert visual_to_logical("(לוטיב)") == "(ביטול)"


def test_number_stored_before_its_dot_moves_to_the_end():
    assert visual_to_logical("ת/לפוטמה ידי לע לוטיב .1") == "1. ביטול על ידי המטופל/ת"


def test_line_without_hebrew_is_not_changed():
    assert visual_to_logical("09.12.2026") == "09.12.2026"
    assert visual_to_logical("cancellations · 1 / 1") == "cancellations · 1 / 1"


# --- Page furniture -----------------------------------------------------------------------------


def test_repeated_header_and_footer_lines_are_removed():
    lines = [
        line(1, 800, "נוהל קליניקה פנימי", size=9),
        line(1, 700, "גוף טקסט ראשון"),
        line(1, 40, "cancellations · 1 / 2", size=9),
        line(2, 800, "נוהל קליניקה פנימי", size=9),
        line(2, 700, "גוף טקסט שני"),
        line(2, 40, "cancellations · 2 / 2", size=9),
    ]
    texts = [item.text for item in remove_page_furniture(lines)]
    assert texts == ["גוף טקסט ראשון", "גוף טקסט שני"]


def test_repeated_line_with_other_digits_counts_as_the_same_line():
    lines = [line(1, 800, "עמוד 1", size=9), line(2, 800, "עמוד 2", size=9), line(2, 500, "גוף")]
    assert [item.text for item in remove_page_furniture(lines)] == ["גוף"]


def test_bare_page_number_is_removed_only_at_the_page_edge():
    lines = [
        line(1, 700, "גוף ראשון"),
        line(1, 500, "7"),  # in the middle of the page: content
        line(1, 40, "1"),  # the last line of the page: a page number
    ]
    assert [item.text for item in remove_page_furniture(lines)] == ["גוף ראשון", "7"]


def test_page_number_line_with_slash_is_removed():
    lines = [line(1, 700, "גוף"), line(1, 40, "3 / 5")]
    assert [item.text for item in remove_page_furniture(lines)] == ["גוף"]


def test_repeated_body_sentence_is_not_removed():
    long_line = "משפט ארוך שחוזר בשני העמודים ואינו כותרת חוזרת כלל ולכן נשאר בתוכן המסמך כמו שהוא"
    lines = [line(1, 700, long_line), line(2, 700, long_line)]
    assert len(remove_page_furniture(lines)) == 2


# --- Title, headings, paragraphs ---------------------------------------------------------------


def test_largest_first_page_line_is_the_title_and_leaves_the_body():
    lines = [line(1, 780, "נוהל ביטול תורים", size=24), line(1, 700, "גוף"), line(2, 700, "עוד גוף")]
    title, rest = title_from_lines(lines, body_size=11 * 1.25)
    assert title == "נוהל ביטול תורים"
    assert [item.text for item in rest] == ["גוף", "עוד גוף"]


def test_no_title_when_first_page_has_no_larger_text():
    lines = [line(1, 700, "גוף"), line(1, 680, "עוד גוף")]
    title, rest = title_from_lines(lines, body_size=11 * 1.25)
    assert title == ""
    assert rest == lines


def test_wrapped_lines_join_and_a_gap_starts_a_new_paragraph():
    lines = [
        line(1, 700, "1. מטרה", size=15),
        line(1, 680, "שורה א"),
        line(1, 662, "שורה ב"),  # 18 pt below: a wrapped line
        line(1, 630, "פסקה ב"),  # 32 pt below: a new paragraph
    ]
    sections = build_sections(lines)
    assert [(s.heading, s.paragraphs) for s in sections] == [("1. מטרה", ["שורה א שורה ב", "פסקה ב"])]


def test_text_before_the_first_heading_is_dropped_when_short():
    lines = [line(1, 700, "קצר"), line(1, 600, "1. מטרה", size=15), line(1, 580, "גוף")]
    assert [s.heading for s in build_sections(lines)] == ["1. מטרה"]


def test_long_text_before_the_first_heading_is_kept_as_preface():
    preface = " ".join(["מילה"] * 80)  # more than 300 characters
    lines = [line(1, 700, preface), line(1, 600, "1. מטרה", size=15), line(1, 580, "גוף")]
    assert [s.heading for s in build_sections(lines)] == ["פתיח", "1. מטרה"]


def test_heading_without_body_is_dropped():
    lines = [
        line(1, 700, "1. ריק", size=15),
        line(1, 640, "2. מלא", size=15),
        line(1, 620, "גוף"),
        line(1, 600, "גוף"),  # body text is most of a page, so the median is body size
        line(1, 580, "גוף"),
    ]
    assert [s.heading for s in build_sections(lines)] == ["2. מלא"]


def test_no_heading_falls_back_to_numbered_windows():
    body = " ".join(f"מילה{i:04d}" for i in range(900))  # about 8000 characters
    lines = [line(1, 800 - i * 14, body[i * 100 : (i + 1) * 100]) for i in range(len(body) // 100 + 1)]
    sections = fallback_sections(lines)
    assert [s.heading for s in sections][:3] == ["חלק 1", "חלק 2", "חלק 3"]
    assert all(len(s.paragraphs[0]) <= 3000 for s in sections)


def test_fallback_windows_are_about_3000_characters_with_overlap():
    text = " ".join(f"w{i:04d}" for i in range(1200))  # about 6000 characters
    pieces = windows(text)
    assert len(pieces) >= 2
    assert all(len(piece) <= 3000 for piece in pieces)
    for before, after in zip(pieces, pieces[1:]):
        assert before.split()[-1] in after[:400]  # the overlap repeats the end of the piece before


def test_long_section_is_split_into_parts_under_the_limit():
    parts = split_long_section("מטרה", ["א" * 3000, "ב" * 3000])
    assert [part.heading for part in parts] == ["מטרה", "מטרה (המשך)"]
    assert all(len("\n\n".join(part.paragraphs)) <= 4000 for part in parts)


def test_paragraph_longer_than_the_limit_is_cut_at_a_space():
    text = " ".join(["מילה"] * 1500)  # about 7500 characters, with spaces
    parts = split_long_section("מטרה", [text])
    assert len(parts) == 2
    assert all(len("\n\n".join(part.paragraphs)) <= 4000 for part in parts)


# --- Errors and limits --------------------------------------------------------------------------


def test_pdf_without_text_raises_the_fixed_scanned_message():
    with pytest.raises(ScannedPdfError) as error:
        extract_clinic_pdf(BLANK_PDF, "scan", "סריקה", "1.0")
    assert str(error.value) == SCANNED_MESSAGE
    assert SCANNED_MESSAGE == (
        "לא ניתן לקרוא טקסט מהקובץ. ייתכן שהוא סריקה (תמונה). יש להעלות PDF עם טקסט שאפשר לסמן."
    )


def test_bytes_that_are_not_a_pdf_raise_not_pdf():
    with pytest.raises(NotPdfError):
        extract_clinic_pdf(b"this is not a pdf file at all", "bad", "כותרת", "1.0")


def test_page_count_over_the_limit_is_refused():
    check_page_count(30)  # the default limit is 30 pages: allowed
    with pytest.raises(TooManyPagesError):
        check_page_count(31)


def test_pdf_over_the_page_limit_is_refused_before_reading_text():
    with pytest.raises(TooManyPagesError):
        extract_clinic_pdf(BLANK_PDF, "long", "ארוך", "1.0", max_pages=0)
