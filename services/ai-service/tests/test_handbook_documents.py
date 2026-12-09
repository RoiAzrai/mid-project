"""The rules for a set of handbook documents: headers, sections, names and the limits. All fictional."""

import pytest

from config import Settings
from handbook_loader import (
    BAD_HEADER,
    DUPLICATE_DOC_ID,
    EMPTY_SECTION,
    FILE_TOO_LARGE,
    NO_HEADER_FIELDS,
    NO_SECTION,
    SECTION_NAME_TOO_LONG,
    SECTION_TOO_LONG,
    TEXT_OUTSIDE_SECTIONS,
    TOO_MANY_CHUNKS,
    TOO_MANY_FILES,
    HandbookDocument,
    HandbookError,
    Limits,
    load_documents,
    parse_documents,
)

LIMITS = Limits()


def plain(name: str = "procedure.md", text: str = "## סעיף\nתוכן\n", title="נוהל", version="1"):
    """A document without a header: the caller sends its title and version."""
    return HandbookDocument(name=name, text=text, title=title, version=version)


def headed(doc_id: str, text: str = "## סעיף\nתוכן\n") -> HandbookDocument:
    return HandbookDocument(
        name=f"{doc_id}.md",
        text=f"---\ndoc_id: {doc_id}\ntitle: כותרת\nversion: 2\n---\n{text}",
    )


def refused(documents: list[HandbookDocument], message: str, limits: Limits = LIMITS) -> None:
    with pytest.raises(HandbookError) as error:
        parse_documents(documents, limits)
    assert str(error.value) == message


# Headers


def test_a_document_without_a_header_gets_one_from_the_fields():
    [chunk] = parse_documents([plain()], LIMITS)
    assert (chunk.chunk_id, chunk.doc_id, chunk.title, chunk.version) == (
        "procedure#1",
        "procedure",
        "נוהל",
        "1",
    )
    assert (chunk.section, chunk.text) == ("סעיף", "תוכן")


def test_the_doc_id_of_a_headerless_document_is_its_name_before_the_last_dot():
    [chunk] = parse_documents([plain(name="a.b.txt")], LIMITS)
    assert chunk.doc_id == "a.b"


def test_a_text_file_has_the_same_rules():
    [chunk] = parse_documents([plain(name="notes.txt")], LIMITS)
    assert chunk.chunk_id == "notes#1"


def test_a_headerless_document_needs_both_a_title_and_a_version():
    refused([HandbookDocument(name="a.md", text="## ס\nת\n", title="כותרת")], NO_HEADER_FIELDS)
    refused([HandbookDocument(name="a.md", text="## ס\nת\n", version="1")], NO_HEADER_FIELDS)


@pytest.mark.parametrize(
    "text",
    [
        "---\ndoc_id: a\ntitle: t\nversion: 1\nextra: x\n---\n## ס\nת\n",  # a field that is not allowed
        "---\ndoc_id: a\ntitle: t\n## ס\nת\n",  # header not closed
        "---\ndoc_id: a\ntitle t\nversion: 1\n---\n## ס\nת\n",  # a line without ': '
        "---\ndoc_id: a\ntitle: t\nversion: " + "1" * 21 + "\n---\n## ס\nת\n",
    ],
    ids=["extra field", "not closed", "line without colon", "version too long"],
)
def test_a_document_with_a_broken_header_is_refused(text):
    refused([HandbookDocument(name="a.md", text=text)], BAD_HEADER)


def test_the_header_of_a_document_with_one_is_used_as_it_is():
    [chunk] = parse_documents([headed("cancellations")], LIMITS)
    assert (chunk.doc_id, chunk.title, chunk.version) == ("cancellations", "כותרת", "2")


# Names


@pytest.mark.parametrize(
    "name",
    ["x.pdf", "x", "../x.md", "dir/x.md", "dir\\x.md", "x\x01.md", "a" * 97 + ".md", ".md"],
)
def test_a_name_that_is_not_a_text_file_name_is_refused(name):
    with pytest.raises(ValueError):
        HandbookDocument(name=name, text="## ס\nת\n")


# Sections


def test_a_document_without_any_section_names_the_required_format():
    refused([plain(text="רק טקסט בלי סעיפים")], NO_SECTION)
    refused([plain(text="\n  \n")], NO_SECTION)


def test_text_before_the_first_section_is_refused():
    refused([plain(text="פתיח\n## סעיף\nתוכן\n")], TEXT_OUTSIDE_SECTIONS)


@pytest.mark.parametrize("text", ["## ס\n\n## ע\nתוכן\n", "##  \nתוכן\n"])
def test_an_empty_section_is_refused(text):
    refused([plain(text=text)], EMPTY_SECTION)


def test_a_section_name_over_200_characters_is_refused():
    refused([plain(text="## " + "א" * 201 + "\nתוכן\n")], SECTION_NAME_TOO_LONG)


def test_a_section_over_the_character_limit_is_refused():
    limits = Limits(max_section_chars=5)
    refused([plain(text="## ס\n123456\n")], SECTION_TOO_LONG, limits)


# The limits of a set


def test_more_documents_than_the_limit_are_refused():
    documents = [headed(f"doc{number}") for number in range(21)]
    refused(documents, TOO_MANY_FILES)


def test_more_sections_than_the_limit_are_refused():
    refused([headed("a", "## ס1\nת\n## ס2\nת\n## ס3\nת\n")], TOO_MANY_CHUNKS, Limits(max_chunks=2))


def test_a_file_over_the_byte_limit_is_refused():
    # Hebrew letters take two bytes each: 6 letters are 12 bytes.
    refused([plain(text="## ס\n" + "א" * 6)], FILE_TOO_LARGE, Limits(max_file_bytes=11))


def test_two_documents_with_one_doc_id_are_refused_even_if_one_has_no_header():
    refused([plain(name="cancellations.md"), headed("cancellations")], DUPLICATE_DOC_ID)


def test_the_limits_in_settings_are_the_limits_of_the_defaults():
    fields = Settings.model_fields
    assert fields["handbook_max_file_bytes"].default == LIMITS.max_file_bytes
    assert fields["handbook_max_files"].default == LIMITS.max_files
    assert fields["handbook_max_chunks"].default == LIMITS.max_chunks
    assert fields["handbook_max_section_chars"].default == LIMITS.max_section_chars


# Reading a folder


def test_the_folder_gives_only_text_files_by_name(tmp_path):
    (tmp_path / "b.txt").write_text("## ס\nת\n", encoding="utf-8")
    (tmp_path / "a.md").write_text("## ס\nת\n", encoding="utf-8")
    (tmp_path / "c.pdf").write_bytes(b"%PDF")
    (tmp_path / "sub").mkdir()
    assert [d.name for d in load_documents(tmp_path)] == ["a.md", "b.txt"]


@pytest.mark.parametrize(
    "title,version",
    [("ת" * 201, "1"), ("כותרת", "1" * 21)],
    ids=["title too long", "version too long"],
)
def test_a_headerless_document_with_an_invalid_field_is_refused_by_the_model(title, version):
    with pytest.raises(ValueError):
        plain(title=title, version=version)
