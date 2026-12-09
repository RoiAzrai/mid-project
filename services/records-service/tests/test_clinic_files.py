"""The clinic file helpers: naming, listing, the document set and the strict text read."""

import os

import boto3
import pytest
from botocore.exceptions import ClientError

from clinic_files import (
    document_set,
    file_id,
    key_for,
    list_files,
    metadata_for,
    read_text,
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
