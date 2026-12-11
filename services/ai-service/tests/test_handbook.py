from pathlib import Path

import pytest

from handbook_loader import (
    DUPLICATE_DOC_ID,
    HANDBOOK_DIR,
    NO_DOCUMENTS,
    HandbookError,
    load_handbook,
)

HEADER = "---\ndoc_id: sample\ntitle: נוהל לדוגמה\nversion: 2.1\n---\n"


def write(directory: Path, text: str, name: str = "sample.md") -> Path:
    (directory / name).write_text(text, encoding="utf-8")
    return directory


def document_text(doc_id: str) -> str:
    return "\n".join(chunk.text for chunk in load_handbook() if chunk.doc_id == doc_id)


def test_one_chunk_per_section_with_the_document_header(tmp_path):
    long_body = "מילה " * 400  # longer than RAG_CHUNK_CHARS: a section is never split
    write(tmp_path, f"{HEADER}\n## ראשון\n\nשורה אחת\n\n### תת סעיף\nשורה שתיים\n\n## שני\n{long_body}\n")

    chunks = load_handbook(tmp_path)

    assert [(c.chunk_id, c.section) for c in chunks] == [("sample#1", "ראשון"), ("sample#2", "שני")]
    assert {(c.doc_id, c.title, c.version) for c in chunks} == {("sample", "נוהל לדוגמה", "2.1")}
    assert chunks[0].text == "שורה אחת\n\n### תת סעיף\nשורה שתיים"
    assert chunks[1].text == long_body.strip()


@pytest.mark.parametrize(
    "text",
    [
        "## סעיף\nתוכן\n",  # no header
        "---\ndoc_id: sample\ntitle: כותרת\n## סעיף\nתוכן\n",  # header not closed
        "---\ndoc_id: sample\ntitle: כותרת\n---\n## סעיף\nתוכן\n",  # no version
        f"{HEADER.replace('version', 'versoin')}## סעיף\nתוכן\n",
        f"{HEADER.replace('2.1', '1' * 21)}## סעיף\nתוכן\n",  # records-service allows 20
        f"{HEADER}טקסט בלי סעיף\n",
        f"{HEADER}פתיח\n## סעיף\nתוכן\n",  # text outside a section would be lost
        f"{HEADER}## סעיף\n\n## עוד\nתוכן\n",  # empty section
        f"{HEADER}## {'א' * 201}\nתוכן\n",  # records-service allows 200
    ],
)
def test_malformed_document_is_rejected(tmp_path, text):
    with pytest.raises(ValueError):
        load_handbook(write(tmp_path, text))


def test_two_documents_with_the_same_doc_id_are_rejected(tmp_path):
    write(tmp_path, f"{HEADER}## סעיף\nתוכן\n", "a.md")
    write(tmp_path, f"{HEADER}## סעיף\nתוכן\n", "b.md")
    with pytest.raises(HandbookError) as error:
        load_handbook(tmp_path)
    assert str(error.value) == DUPLICATE_DOC_ID


def test_empty_handbook_is_rejected(tmp_path):
    with pytest.raises(HandbookError) as error:
        load_handbook(tmp_path)
    assert str(error.value) == NO_DOCUMENTS


def test_shipped_handbook_has_the_five_topics():
    chunks = load_handbook()

    assert {c.doc_id for c in chunks} == {
        "cancellations",
        "documentation",
        "emergency-referral",
        "recording-consent",
        "session-preparation",
    }
    assert len({c.chunk_id for c in chunks}) == len(chunks)
    assert {c.doc_id: c.version for c in chunks} == {
        "cancellations": "1.0",
        "documentation": "1.1",
        "emergency-referral": "1.0",
        "recording-consent": "1.1",
        "session-preparation": "1.0",
    }
    assert all(len(c.text) <= 800 for c in chunks)  # the default RAG_CHUNK_CHARS


def test_recording_consent_document_states_the_current_rule():
    text = document_text("recording-consent")

    assert "ההסכמה היא לפגישה זו בלבד" in text
    assert "אפשר לבטל אותה עד שההקלטה מועלית" in text
    assert "אחרי ההעלאה לא ניתן לבטל את ההסכמה" in text
    assert "רק המטפל/ת יכול/ה למחוק את ההקלטה, התמלול או הסיכום דרך האפליקציה" in text


def test_documentation_document_says_therapist_edits_and_deletes_written_records():
    text = document_text("documentation")

    assert "מתעדים פגישה כרשומה כתובה" in text
    assert "המטפל/ת יכול/ה לערוך את הטקסט ואת המשימות לבית של רשומה כתובה, או למחוק אותה" in text
    assert "אין עריכה או מחיקה של רשומה" not in text


def test_emergency_referral_document_gives_the_emergency_lines():
    text = document_text("emergency-referral")

    assert "1201" in text
    assert "101" in text


def test_docker_image_includes_the_handbook():
    dockerfile = (HANDBOOK_DIR.parent / "Dockerfile").read_text()
    assert f"COPY {HANDBOOK_DIR.name} ./{HANDBOOK_DIR.name}\n" in dockerfile
