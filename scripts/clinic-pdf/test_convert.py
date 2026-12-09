"""Unit tests for the markdown -> HTML converter in generate.py (no Chromium needed)."""

import generate


def test_paragraph_joins_consecutive_lines_with_space():
    html_out = generate.render_blocks(["שורה ראשונה", "שורה שנייה", "", "פסקה נפרדת"])
    assert html_out == "<p>שורה ראשונה שורה שנייה</p>\n<p>פסקה נפרדת</p>"


def test_bullet_list_becomes_ul():
    html_out = generate.render_blocks(["- ראשון", "- שני"])
    assert html_out == "<ul><li>ראשון</li><li>שני</li></ul>"


def test_ordered_list_becomes_ol():
    html_out = generate.render_blocks(["1. צעד א", "2. צעד ב"])
    assert html_out == "<ol><li>צעד א</li><li>צעד ב</li></ol>"


def test_table_has_th_header_row_and_skips_separator():
    lines = ["| מצב | פעולה |", "|---|---|", "| ביטול | שעה פנויה |"]
    html_out = generate.render_blocks(lines)
    assert "<th>מצב</th><th>פעולה</th>" in html_out
    assert "<td>ביטול</td><td>שעה פנויה</td>" in html_out
    assert "---" not in html_out


def test_blockquote_becomes_callout_with_warning_label():
    html_out = generate.render_blocks(["> לא לשלוח הודעה למטופל/ת"])
    assert html_out == (
        '<div class="callout"><strong>חשוב: </strong>לא לשלוח הודעה למטופל/ת</div>'
    )


def test_html_is_escaped_in_text_and_cells():
    html_out = generate.render_blocks(["<script>alert(1)</script> & \"x\"", "| <b> | y |", "|---|---|"])
    assert "<script>" not in html_out
    assert "&lt;script&gt;alert(1)&lt;/script&gt; &amp; &quot;x&quot;" in html_out
    assert "<b>" not in html_out
    assert "&lt;b&gt;" in html_out


def test_sections_numbered_from_one():
    body = "## ראשון\n\nגוף א\n\n## שני\n\nגוף ב\n\n## שלישי\n\nגוף ג\n"
    html_out = generate.markdown_to_sections_html(body)
    assert '<span class="n">1.</span> ראשון</h2>' in html_out
    assert '<span class="n">2.</span> שני</h2>' in html_out
    assert '<span class="n">3.</span> שלישי</h2>' in html_out
    assert html_out.count("<section>") == 3


def test_front_matter_is_parsed_and_body_returned():
    text = "---\ndoc_id: cancellations\ntitle: נוהל ביטול תורים\nversion: 1.0\n---\n\n## א\n\nטקסט\n"
    meta, body = generate.parse_front_matter(text)
    assert meta == {"doc_id": "cancellations", "title": "נוהל ביטול תורים", "version": "1.0"}
    assert body.lstrip().startswith("## א")


def test_body_placeholders_are_not_refilled():
    meta = {"doc_id": "x", "title": "כותרת", "version": "1.0"}
    page = generate.build_html(meta, "## א\n\nהטקסט הזה כולל {{TITLE}} ו-{{SECTIONS}} כמילים\n")
    assert "הטקסט הזה כולל {{TITLE}} ו-{{SECTIONS}} כמילים" in page
    assert page.count("<title>כותרת</title>") == 1
