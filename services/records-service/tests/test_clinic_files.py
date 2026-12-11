"""The clinic file helpers: naming, listing, the document set and the strict text read."""

import os

import boto3
import pytest
from botocore.exceptions import ClientError

from clinic_files import (
    document_set,
    download_content_type,
    download_disposition,
    file_id,
    key_for,
    list_files,
    metadata_for,
    read_text,
    stored_content_type,
    text_key_for,
)
from config import get_settings
from storage import Storage


@pytest.fixture
def s3():
    return boto3.client("s3", region_name=os.environ["AWS_REGION"])


def store(s3, name: str, body: bytes, metadata: dict | None = None) -> None:
    s3.put_object(
        Bucket=os.environ["FILES_BUCKET"],
        Key=key_for(file_id(name)),
        Body=body,
        Metadata=metadata or {},
    )


def real_storage() -> Storage:
    return Storage(get_settings())


def test_a_name_outside_the_plain_set_gets_a_hashed_id_with_its_extension():
    value = file_id("שלום.txt")
    assert value.startswith("file-") and value.endswith(".txt")


def test_list_skips_an_object_whose_metadata_is_missing(s3):
    store(s3, "raw.md", b"# T\n## S\nx")
    store(s3, "ok.md", b"# T\n## S\nx", metadata_for("ok.md", "OK", "1", "dev-t1"))
    assert [item.name for item in list_files(real_storage())] == ["ok.md"]


def test_document_set_leaves_out_the_skipped_file(s3):
    store(s3, "a.md", b"# A\n## S\nx", metadata_for("a.md", "A", "1", "dev-t1"))
    store(s3, "b.md", b"# B\n## S\ny", metadata_for("b.md", "B", "1", "dev-t1"))
    storage = real_storage()
    documents = document_set(storage, list_files(storage), skip="a.md")
    assert [doc["name"] for doc in documents] == ["b.md"]


def test_read_text_returns_none_for_a_missing_file():
    assert read_text(real_storage(), "nothere.md") is None


def test_head_passes_on_an_error_that_is_not_a_missing_object(monkeypatch):
    storage = real_storage()

    def denied(**_):
        raise ClientError({"Error": {"Code": "AccessDenied"}}, "HeadObject")

    monkeypatch.setattr(storage.client, "head_object", denied)
    with pytest.raises(ClientError):
        storage.head("clinic/handbook/a.md")


def test_list_skips_a_file_deleted_between_the_listing_and_the_check(s3, monkeypatch):
    store(s3, "gone.md", b"# T\n## S\nx", metadata_for("gone.md", "G", "1", "dev-t1"))
    storage = real_storage()
    monkeypatch.setattr(storage, "head", lambda key: None)
    assert list_files(storage) == []


def test_document_set_skips_a_stored_file_that_is_not_text(s3):
    store(s3, "bin.md", b"\xff\xfe\x00", metadata_for("bin.md", "B", "1", "dev-t1"))
    storage = real_storage()
    assert document_set(storage, list_files(storage)) == []


def test_a_new_file_is_stored_with_the_utf8_charset():
    assert stored_content_type("text/markdown") == "text/markdown; charset=utf-8"
    assert stored_content_type("text/plain") == "text/plain; charset=utf-8"


def test_a_download_has_the_type_of_its_extension_and_text_plain_by_default():
    assert download_content_type("a.md") == "text/markdown; charset=utf-8"
    assert download_content_type("B.TXT") == "text/plain; charset=utf-8"
    assert download_content_type("odd.bin") == "text/plain; charset=utf-8"
    assert download_content_type("a.pdf") == "application/pdf"


def test_a_download_name_cannot_break_out_of_the_quoted_fallback():
    assert download_disposition('a"b;c\\d.md') == (
        'attachment; filename="a_b_c_d.md"; filename*=UTF-8\'\'a%22b%3Bc%5Cd.md'
    )


def test_document_set_sends_a_pdf_as_md_with_its_extracted_text(s3):
    store(s3, "guide.pdf", b"%PDF-1.4 original", metadata_for("guide.pdf", "מדריך", "2", "dev-t1"))
    s3.put_object(Bucket=os.environ["FILES_BUCKET"], Key=text_key_for(file_id("guide.pdf")), Body="# text".encode())
    storage = real_storage()
    documents = document_set(storage, list_files(storage))
    assert documents == [{"name": "guide.md", "text": "# text", "title": "מדריך", "version": "2"}]


def test_document_set_leaves_out_a_pdf_without_its_text(s3):
    store(s3, "guide.pdf", b"%PDF-1.4 original", metadata_for("guide.pdf", "מדריך", "2", "dev-t1"))
    storage = real_storage()
    assert document_set(storage, list_files(storage)) == []


def test_a_pdf_keeps_its_own_content_type_and_a_text_key_is_outside_the_listing():
    assert stored_content_type("application/pdf") == "application/pdf"
    assert stored_content_type("text/markdown") == "text/markdown; charset=utf-8"
    assert text_key_for("guide.pdf") == "clinic/handbook-text/guide.pdf.md"
    assert not text_key_for("guide.pdf").startswith("clinic/handbook/")
