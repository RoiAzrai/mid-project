"""The clinic handbook files. Every status a route can return has a test here. The ai-service is a
fake (httpx.MockTransport) that records what it was sent: no real network, no real model."""

import json
import os
from urllib.parse import parse_qs, urlparse

import boto3
import httpx
import pytest
from botocore.exceptions import ClientError
from conftest import create_patient, patient, therapist
from fastapi.testclient import TestClient

import clinic_messages as messages
from clinic_files import file_id, key_for, metadata_for

SECRET = "handbook-test-secret-0123456789abcdef"
BUCKET = os.environ.get("FILES_BUCKET", "")


class FakeAi:
    """Stands in for ai-service's /internal/handbook. `reject` makes it refuse the set with a
    fixed message; `down` makes the connection fail."""

    def __init__(self):
        self.received: list[list[dict]] = []
        self.reject: str | None = None
        self.down = False

    def handler(self, request: httpx.Request) -> httpx.Response:
        if self.down:
            raise httpx.ConnectError("down")
        if request.method == "GET" and request.url.path == "/internal/handbook/status":
            return httpx.Response(200, json={"generation": len(self.received)})
        body = json.loads(request.content)
        if self.reject:
            return httpx.Response(422, json={"detail": self.reject})
        self.received.append(body["documents"])
        return httpx.Response(200, json={"status": "ok"})

    @property
    def last_names(self) -> list[str]:
        return sorted(doc["name"] for doc in self.received[-1])


@pytest.fixture
def ai() -> FakeAi:
    return FakeAi()


def open_client(ai: FakeAi) -> TestClient:
    """Settings are read when the app is built, so an env change needs a new app."""
    from main import create_app

    return TestClient(create_app(handbook_transport=httpx.MockTransport(ai.handler)))


@pytest.fixture
def client(ai: FakeAi, monkeypatch: pytest.MonkeyPatch) -> TestClient:
    monkeypatch.setenv("HANDBOOK_SERVICE_SECRET", SECRET)
    with open_client(ai) as test_client:
        yield test_client


@pytest.fixture
def s3():
    return boto3.client("s3", region_name=os.environ["AWS_REGION"])


def put(s3, name: str, body: bytes = b"# T\n\n## S\ntext", title: str = "T", version: str = "1"):
    """An object as a finished upload leaves it: the key and metadata this service would sign."""
    from clinic_files import file_id

    s3.put_object(
        Bucket=BUCKET,
        Key=key_for(file_id(name)),
        Body=body,
        ContentType="text/markdown" if name.endswith(".md") else "text/plain",
        Metadata=metadata_for(name, title, version, "dev-t1"),
    )


def object_exists(s3, name: str) -> bool:
    from clinic_files import file_id

    try:
        s3.head_object(Bucket=BUCKET, Key=key_for(file_id(name)))
        return True
    except ClientError:
        return False


SECRET_HEADER = {"X-Service-Secret": SECRET}


# --- list ----------------------------------------------------------------------------------------


def test_list_returns_the_files_for_a_therapist(client, s3):
    put(s3, "a.md")
    response = client.get("/clinic/files", headers=therapist())
    assert response.status_code == 200
    assert [item["name"] for item in response.json()] == ["a.md"]


def test_list_refuses_a_request_without_a_login(client):
    assert client.get("/clinic/files").status_code == 401


def test_list_refuses_a_patient(client):
    pid = create_patient_for(client)
    assert client.get("/clinic/files", headers=patient(pid)).status_code == 403


def create_patient_for(client) -> str:
    return create_patient(client)


# --- create (presigned POST) ---------------------------------------------------------------------


def test_create_returns_a_signed_upload_form(client):
    response = client.post(
        "/clinic/files",
        headers=therapist(),
        json={"name": "new.md", "content_type": "text/markdown", "title": "New", "version": "1"},
    )
    assert response.status_code == 201
    body = response.json()
    assert body["id"] == "new.md"
    assert body["upload"]["fields"]["Content-Type"] == "text/markdown; charset=utf-8"
    assert body["upload"]["fields"]["x-amz-meta-uploaded-by"] == "dev-t1"


def test_create_refuses_a_request_without_a_login(client):
    body = {"name": "a.md", "content_type": "text/markdown", "title": "A", "version": "1"}
    assert client.post("/clinic/files", json=body).status_code == 401


def test_create_refuses_a_patient(client):
    pid = create_patient_for(client)
    body = {"name": "a.md", "content_type": "text/markdown", "title": "A", "version": "1"}
    assert client.post("/clinic/files", headers=patient(pid), json=body).status_code == 403


def test_create_refuses_a_name_that_is_not_md_or_txt(client):
    body = {"name": "a.pdf", "content_type": "text/markdown", "title": "A", "version": "1"}
    assert client.post("/clinic/files", headers=therapist(), json=body).status_code == 422


def test_create_refuses_a_content_type_that_does_not_match_the_extension(client):
    body = {"name": "a.md", "content_type": "text/plain", "title": "A", "version": "1"}
    assert client.post("/clinic/files", headers=therapist(), json=body).status_code == 422


def test_create_refuses_a_name_with_a_slash(client):
    body = {"name": "x/a.md", "content_type": "text/markdown", "title": "A", "version": "1"}
    assert client.post("/clinic/files", headers=therapist(), json=body).status_code == 422


def test_create_refuses_a_name_already_taken(client, s3):
    put(s3, "a.md")
    body = {"name": "a.md", "content_type": "text/markdown", "title": "A", "version": "1"}
    response = client.post("/clinic/files", headers=therapist(), json=body)
    assert response.status_code == 409
    assert response.json()["detail"] == messages.NAME_TAKEN


def test_create_refuses_the_same_stem_with_another_extension(client, s3):
    put(s3, "a.md")
    body = {"name": "A.txt", "content_type": "text/plain", "title": "A", "version": "1"}
    assert client.post("/clinic/files", headers=therapist(), json=body).status_code == 409


def test_create_refuses_when_the_collection_is_full(ai, s3, monkeypatch):
    monkeypatch.setenv("HANDBOOK_SERVICE_SECRET", SECRET)
    monkeypatch.setenv("HANDBOOK_MAX_FILES", "1")
    put(s3, "a.md")
    body = {"name": "b.md", "content_type": "text/markdown", "title": "B", "version": "1"}
    with open_client(ai) as small:
        response = small.post("/clinic/files", headers=therapist(), json=body)
    assert response.status_code == 422
    assert response.json()["detail"] == messages.TOO_MANY_FILES_HERE


# --- finished ------------------------------------------------------------------------------------


def test_finished_keeps_the_file_when_the_ai_accepts_the_set(client, s3, ai):
    put(s3, "new.md")
    response = client.post("/clinic/files/new.md/finished", headers=therapist())
    assert response.status_code == 200
    assert response.json()["name"] == "new.md"
    assert ai.last_names == ["new.md"]
    assert object_exists(s3, "new.md")


def test_finished_refuses_a_request_without_a_login(client, s3):
    put(s3, "new.md")
    assert client.post("/clinic/files/new.md/finished").status_code == 401


def test_finished_refuses_a_patient(client, s3):
    put(s3, "new.md")
    pid = create_patient_for(client)
    assert client.post("/clinic/files/new.md/finished", headers=patient(pid)).status_code == 403


def test_finished_refuses_an_id_that_is_not_a_plain_name(client):
    assert client.post("/clinic/files/bad%20id/finished", headers=therapist()).status_code == 404


def test_create_refuses_a_key_that_is_already_in_the_store(client, s3):
    # An object with no metadata is not listed, but its key is still taken.
    s3.put_object(Bucket=BUCKET, Key=key_for("x.md"), Body=b"# T\n## S\nx")
    body = {"name": "x.md", "content_type": "text/markdown", "title": "X", "version": "1"}
    assert client.post("/clinic/files", headers=therapist(), json=body).status_code == 409


def test_create_gives_a_name_outside_the_plain_set_a_hashed_key(client):
    body = {"name": "שלום.md", "content_type": "text/markdown", "title": "שלום", "version": "1"}
    response = client.post("/clinic/files", headers=therapist(), json=body)
    assert response.status_code == 201
    assert response.json()["id"].startswith("file-")
    assert "/" not in response.json()["id"]


def test_finished_refuses_a_file_over_the_limit_on_count_and_removes_it(ai, s3, monkeypatch):
    monkeypatch.setenv("HANDBOOK_SERVICE_SECRET", SECRET)
    monkeypatch.setenv("HANDBOOK_MAX_FILES", "1")
    put(s3, "a.md")
    put(s3, "b.md")
    with open_client(ai) as small:
        response = small.post("/clinic/files/b.md/finished", headers=therapist())
    assert response.status_code == 422
    assert response.json()["detail"] == messages.TOO_MANY_FILES_HERE
    assert not object_exists(s3, "b.md")
    assert ai.received == []


def test_finished_refuses_a_file_over_the_size_limit_and_removes_it(ai, s3, monkeypatch):
    monkeypatch.setenv("HANDBOOK_SERVICE_SECRET", SECRET)
    monkeypatch.setenv("HANDBOOK_MAX_FILE_BYTES", "8")
    put(s3, "big.md", body=b"# T\n## S\nmore than eight bytes")
    with open_client(ai) as small:
        response = small.post("/clinic/files/big.md/finished", headers=therapist())
    assert response.status_code == 422
    assert response.json()["detail"] == messages.FILE_TOO_LARGE_HERE
    assert not object_exists(s3, "big.md")


def test_finished_refuses_when_nothing_was_uploaded(client):
    response = client.post("/clinic/files/new.md/finished", headers=therapist())
    assert response.status_code == 409
    assert response.json()["detail"] == messages.UPLOAD_NOT_DONE


def test_finished_refuses_an_object_without_metadata(client, s3):
    from clinic_files import file_id

    s3.put_object(Bucket=BUCKET, Key=key_for(file_id("raw.md")), Body=b"# T\n## S\nx")
    response = client.post("/clinic/files/raw.md/finished", headers=therapist())
    assert response.status_code == 409


def test_finished_removes_the_file_when_the_ai_refuses_the_set(client, s3, ai):
    put(s3, "bad.md")
    ai.reject = messages.AI_NO_SECTION
    response = client.post("/clinic/files/bad.md/finished", headers=therapist())
    assert response.status_code == 422
    assert response.json()["detail"] == messages.AI_NO_SECTION
    assert not object_exists(s3, "bad.md")


def test_finished_shows_a_generic_message_for_an_unknown_refusal(client, s3, ai):
    put(s3, "bad.md")
    ai.reject = "a raw body from the model"
    response = client.post("/clinic/files/bad.md/finished", headers=therapist())
    assert response.status_code == 422
    assert response.json()["detail"] == messages.GENERIC_REFUSAL
    assert "raw body" not in response.text


def test_finished_removes_the_file_when_the_ai_is_down(client, s3, ai):
    put(s3, "new.md")
    ai.down = True
    response = client.post("/clinic/files/new.md/finished", headers=therapist())
    assert response.status_code == 502
    assert response.json()["detail"] == messages.INDEX_UNAVAILABLE
    assert not object_exists(s3, "new.md")


def test_finished_refuses_a_file_that_is_not_utf8_text(client, s3, ai):
    put(s3, "bin.md", body=b"\xff\xfe\x00")
    response = client.post("/clinic/files/bin.md/finished", headers=therapist())
    assert response.status_code == 422
    assert response.json()["detail"] == messages.NOT_TEXT
    assert not object_exists(s3, "bin.md")


# --- delete --------------------------------------------------------------------------------------


def test_delete_updates_the_index_then_removes_the_file(client, s3, ai):
    put(s3, "a.md")
    put(s3, "b.md")
    response = client.delete("/clinic/files/a.md", headers=therapist())
    assert response.status_code == 200
    assert ai.last_names == ["b.md"]
    assert not object_exists(s3, "a.md")
    assert object_exists(s3, "b.md")


def test_delete_refuses_a_request_without_a_login(client, s3):
    put(s3, "a.md")
    put(s3, "b.md")
    assert client.delete("/clinic/files/a.md").status_code == 401


def test_delete_refuses_a_patient(client, s3):
    put(s3, "a.md")
    put(s3, "b.md")
    pid = create_patient_for(client)
    assert client.delete("/clinic/files/a.md", headers=patient(pid)).status_code == 403


def test_delete_refuses_a_file_that_does_not_exist(client, s3):
    put(s3, "a.md")
    put(s3, "b.md")
    assert client.delete("/clinic/files/missing.md", headers=therapist()).status_code == 404


def test_delete_refuses_the_last_file(client, s3, ai):
    put(s3, "only.md")
    response = client.delete("/clinic/files/only.md", headers=therapist())
    assert response.status_code == 409
    assert response.json()["detail"] == messages.LAST_FILE
    assert object_exists(s3, "only.md")
    assert ai.received == []


def test_delete_keeps_the_file_when_the_ai_refuses_the_smaller_set(client, s3, ai):
    put(s3, "a.md")
    put(s3, "b.md")
    ai.reject = messages.AI_NO_DOCUMENTS
    response = client.delete("/clinic/files/a.md", headers=therapist())
    assert response.status_code == 422
    assert object_exists(s3, "a.md")


def test_delete_keeps_the_file_when_the_ai_is_down(client, s3, ai):
    put(s3, "a.md")
    put(s3, "b.md")
    ai.down = True
    response = client.delete("/clinic/files/a.md", headers=therapist())
    assert response.status_code == 502
    assert object_exists(s3, "a.md")


# --- download ------------------------------------------------------------------------------------


def test_download_returns_a_short_lived_url(client, s3):
    put(s3, "a.md")
    response = client.get("/clinic/files/a.md/download", headers=therapist())
    assert response.status_code == 200
    assert response.json()["url"].startswith("http")
    assert response.json()["expires_in_seconds"] > 0


def signed_params(url: str) -> dict[str, list[str]]:
    return parse_qs(urlparse(url).query)


def test_download_asks_s3_for_an_attachment_with_the_utf8_type(client, s3):
    put(s3, "a.md")
    url = client.get("/clinic/files/a.md/download", headers=therapist()).json()["url"]
    params = signed_params(url)
    assert params["response-content-type"] == ["text/markdown; charset=utf-8"]
    assert params["response-content-disposition"] == ["attachment; filename=\"a.md\"; filename*=UTF-8''a.md"]
    assert params["X-Amz-Expires"] == ["300"]


def test_download_of_a_hebrew_name_has_an_ascii_fallback_and_the_encoded_name(client, s3):
    put(s3, "שלום.txt")
    file = file_id("שלום.txt")
    url = client.get(f"/clinic/files/{file}/download", headers=therapist()).json()["url"]
    params = signed_params(url)
    assert params["response-content-type"] == ["text/plain; charset=utf-8"]
    assert params["response-content-disposition"] == [
        "attachment; filename=\"____.txt\"; filename*=UTF-8''%D7%A9%D7%9C%D7%95%D7%9D.txt"
    ]


def test_download_refuses_a_request_without_a_login(client, s3):
    put(s3, "a.md")
    assert client.get("/clinic/files/a.md/download").status_code == 401


def test_download_refuses_a_patient(client, s3):
    put(s3, "a.md")
    pid = create_patient_for(client)
    assert client.get("/clinic/files/a.md/download", headers=patient(pid)).status_code == 403


def test_download_refuses_a_missing_file(client):
    assert client.get("/clinic/files/missing.md/download", headers=therapist()).status_code == 404


# --- index status --------------------------------------------------------------------------------


def test_index_status_is_read_from_the_ai_service(client):
    response = client.get("/clinic/index", headers=therapist())
    assert response.status_code == 200
    assert "generation" in response.json()


def test_index_status_refuses_a_request_without_a_login(client):
    assert client.get("/clinic/index").status_code == 401


def test_index_status_refuses_a_patient(client):
    pid = create_patient_for(client)
    assert client.get("/clinic/index", headers=patient(pid)).status_code == 403


def test_index_status_shows_a_fixed_message_when_the_ai_is_down(client, ai):
    ai.down = True
    response = client.get("/clinic/index", headers=therapist())
    assert response.status_code == 502
    assert response.json()["detail"] == messages.INDEX_STATUS_UNAVAILABLE


# --- internal documents (ai-service reads the set with the shared secret) ------------------------


def test_internal_documents_returns_the_set_with_the_secret(client, s3):
    put(s3, "a.md", body="# T\n\n## S\nתוכן".encode())
    response = client.get("/internal/handbook/documents", headers=SECRET_HEADER)
    assert response.status_code == 200
    documents = response.json()["documents"]
    assert [doc["name"] for doc in documents] == ["a.md"]
    assert documents[0]["text"].startswith("# T")


def test_internal_documents_refuses_a_missing_secret(client, s3):
    put(s3, "a.md")
    assert client.get("/internal/handbook/documents").status_code == 401


def test_internal_documents_refuses_a_wrong_secret(client, s3):
    put(s3, "a.md")
    response = client.get("/internal/handbook/documents", headers={"X-Service-Secret": "wrong"})
    assert response.status_code == 401


def test_internal_documents_refuses_a_therapist_login(client, s3):
    put(s3, "a.md")
    assert client.get("/internal/handbook/documents", headers=therapist()).status_code == 401


def test_internal_documents_refuses_everything_when_no_secret_is_configured(s3, monkeypatch):
    monkeypatch.delenv("HANDBOOK_SERVICE_SECRET", raising=False)
    put(s3, "a.md")
    with open_client(FakeAi()) as bare:
        assert bare.get("/internal/handbook/documents", headers={"X-Service-Secret": ""}).status_code == 401


# --- PDF sources ---------------------------------------------------------------------------------


def blank_pdf(pages: int = 1) -> bytes:
    """A PDF of blank pages, with no text: a valid file that a scan would look like."""
    kids = " ".join(f"{3 + 2 * i} 0 R" for i in range(pages))
    objects = [
        "1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj",
        f"2 0 obj << /Type /Pages /Kids [{kids}] /Count {pages} >> endobj",
    ]
    for i in range(pages):
        number = 3 + 2 * i
        objects.append(
            f"{number} 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842]"
            f" /Contents {number + 1} 0 R /Resources << >> >> endobj"
        )
        objects.append(f"{number + 1} 0 obj << /Length 0 >> stream\n\nendstream endobj")
    return ("%PDF-1.4\n" + "\n".join(objects) + "\ntrailer << /Root 1 0 R >>\n%%EOF\n").encode()


PDF_MARKDOWN = "---\ndoc_id: pdf-doc\ntitle: מסמך מ-PDF\nversion: 1\n---\n\n## סעיף\n\nטקסט מהקובץ.\n"


def put_pdf(s3, name: str, body: bytes, title: str = "מסמך מ-PDF", version: str = "1") -> None:
    """A PDF object as a finished browser upload leaves it in S3."""
    s3.put_object(
        Bucket=BUCKET,
        Key=key_for(file_id(name)),
        Body=body,
        ContentType="application/pdf",
        Metadata=metadata_for(name, title, version, "dev-t1"),
    )


def pdf_text_exists(s3, name: str) -> bool:
    from clinic_files import text_key_for

    try:
        s3.head_object(Bucket=BUCKET, Key=text_key_for(file_id(name)))
        return True
    except ClientError:
        return False


def test_create_returns_a_pdf_form_with_the_pdf_type_and_an_attachment_disposition(client):
    body = {"name": "guide.pdf", "content_type": "application/pdf", "title": "מדריך", "version": "1"}
    response = client.post("/clinic/files", headers=therapist(), json=body)
    assert response.status_code == 201
    fields = response.json()["upload"]["fields"]
    assert fields["Content-Type"] == "application/pdf"
    assert fields["Content-Disposition"].startswith("attachment; filename=")


def test_create_accepts_the_generic_binary_type_for_a_pdf(client):
    body = {"name": "guide.pdf", "content_type": "application/octet-stream", "title": "מדריך", "version": "1"}
    assert client.post("/clinic/files", headers=therapist(), json=body).status_code == 201


def test_create_refuses_a_pdf_name_with_a_markdown_type(client):
    body = {"name": "guide.pdf", "content_type": "text/markdown", "title": "מדריך", "version": "1"}
    assert client.post("/clinic/files", headers=therapist(), json=body).status_code == 422


def test_create_refuses_a_pdf_with_the_same_stem_as_an_md_file(client, s3):
    put(s3, "guide.md")
    body = {"name": "guide.pdf", "content_type": "application/pdf", "title": "מדריך", "version": "1"}
    response = client.post("/clinic/files", headers=therapist(), json=body)
    assert response.status_code == 409
    assert response.json()["detail"] == messages.NAME_TAKEN


def test_finished_keeps_a_pdf_original_and_sends_its_text_to_the_ai_as_md(client, s3, ai, monkeypatch):
    import clinic

    seen = {}

    def fake_extract(data, doc_id, title, version, max_pages):
        seen.update(doc_id=doc_id, title=title, version=version, max_pages=max_pages, size=len(data))
        return PDF_MARKDOWN

    monkeypatch.setattr(clinic, "extract_clinic_pdf", fake_extract)
    put_pdf(s3, "pdf-doc.pdf", blank_pdf())
    response = client.post("/clinic/files/pdf-doc.pdf/finished", headers=therapist())
    assert response.status_code == 200
    assert response.json()["name"] == "pdf-doc.pdf"
    assert seen == {"doc_id": "pdf-doc", "title": "מסמך מ-PDF", "version": "1", "max_pages": 30, "size": len(blank_pdf())}
    assert ai.last_names == ["pdf-doc.md"]
    assert ai.received[-1][0]["text"] == PDF_MARKDOWN
    assert object_exists(s3, "pdf-doc.pdf")
    assert pdf_text_exists(s3, "pdf-doc.pdf")
    original = s3.head_object(Bucket=BUCKET, Key=key_for(file_id("pdf-doc.pdf")))
    assert original["ContentType"] == "application/pdf"


def test_finished_refuses_a_fake_pdf_and_removes_it(client, s3, ai):
    put_pdf(s3, "fake.pdf", b"this is plain text, not a PDF")
    response = client.post("/clinic/files/fake.pdf/finished", headers=therapist())
    assert response.status_code == 422
    assert response.json()["detail"] == messages.NOT_PDF
    assert not object_exists(s3, "fake.pdf")
    assert ai.received == []


def test_finished_refuses_a_pdf_over_the_size_limit_with_413(ai, s3, monkeypatch):
    monkeypatch.setenv("HANDBOOK_SERVICE_SECRET", SECRET)
    monkeypatch.setenv("CLINIC_PDF_MAX_BYTES", str(1024 * 1024))
    put_pdf(s3, "big.pdf", blank_pdf() + b" " * (1024 * 1024))  # a valid PDF with trailing padding, 1 MB over
    with open_client(ai) as small:
        response = small.post("/clinic/files/big.pdf/finished", headers=therapist())
    assert response.status_code == 413
    assert response.json()["detail"] == "הקובץ גדול מדי. המקסימום 1 MB."
    assert not object_exists(s3, "big.pdf")
    assert ai.received == []


def test_finished_refuses_a_pdf_over_the_page_limit_with_422(ai, s3, monkeypatch):
    monkeypatch.setenv("HANDBOOK_SERVICE_SECRET", SECRET)
    monkeypatch.setenv("CLINIC_PDF_MAX_PAGES", "1")
    put_pdf(s3, "long.pdf", blank_pdf(pages=2))
    with open_client(ai) as small:
        response = small.post("/clinic/files/long.pdf/finished", headers=therapist())
    assert response.status_code == 422
    assert response.json()["detail"] == "המסמך ארוך מדי: מותר עד 1 עמודים."
    assert not object_exists(s3, "long.pdf")
    assert ai.received == []


def test_finished_refuses_a_scanned_pdf_with_the_fixed_message(client, s3, ai):
    from clinic_pdf_text import SCANNED_MESSAGE

    put_pdf(s3, "scan.pdf", blank_pdf())
    response = client.post("/clinic/files/scan.pdf/finished", headers=therapist())
    assert response.status_code == 422
    assert response.json()["detail"] == SCANNED_MESSAGE
    assert not object_exists(s3, "scan.pdf")
    assert ai.received == []


def test_finished_removes_the_pdf_and_its_text_when_the_ai_refuses_the_set(client, s3, ai, monkeypatch):
    import clinic

    monkeypatch.setattr(clinic, "extract_clinic_pdf", lambda *args, **kwargs: PDF_MARKDOWN)
    ai.reject = "המסמך לא תקין"
    put_pdf(s3, "refused.pdf", blank_pdf())
    response = client.post("/clinic/files/refused.pdf/finished", headers=therapist())
    assert response.status_code == 422
    assert not object_exists(s3, "refused.pdf")
    assert not pdf_text_exists(s3, "refused.pdf")


def test_delete_removes_a_pdf_its_text_and_its_part_of_the_index(client, s3, ai, monkeypatch):
    import clinic

    monkeypatch.setattr(clinic, "extract_clinic_pdf", lambda *args, **kwargs: PDF_MARKDOWN)
    put(s3, "a.md")
    put_pdf(s3, "b.pdf", blank_pdf())
    assert client.post("/clinic/files/b.pdf/finished", headers=therapist()).status_code == 200
    assert ai.last_names == ["a.md", "b.md"]
    response = client.delete("/clinic/files/b.pdf", headers=therapist())
    assert response.status_code == 200
    assert ai.last_names == ["a.md"]
    assert not object_exists(s3, "b.pdf")
    assert not pdf_text_exists(s3, "b.pdf")


def test_download_of_a_pdf_asks_for_the_pdf_type_as_an_attachment(client, s3):
    put_pdf(s3, "guide.pdf", blank_pdf())
    response = client.get("/clinic/files/guide.pdf/download", headers=therapist())
    assert response.status_code == 200
    query = parse_qs(urlparse(response.json()["url"]).query)
    assert query["response-content-type"] == ["application/pdf"]
    assert query["response-content-disposition"][0].startswith("attachment;")


def test_finished_refuses_a_pdf_that_fails_in_extraction_with_422_and_removes_it(ai, s3, monkeypatch, caplog):
    import clinic

    def broken(*args, **kwargs):
        raise IndexError("SECRET-PATIENT-TEXT inside the broken stream")

    monkeypatch.setattr(clinic, "extract_clinic_pdf", broken)
    put_pdf(s3, "broken.pdf", blank_pdf())
    with caplog.at_level("WARNING"):
        client = open_client(ai)
        with client as test_client:
            response = test_client.post("/clinic/files/broken.pdf/finished", headers=therapist())
    assert response.status_code == 422
    assert response.json()["detail"] == messages.NOT_PDF
    assert not object_exists(s3, "broken.pdf")
    assert not pdf_text_exists(s3, "broken.pdf")
    assert ai.received == []
    # The log names the exception type only, never its message or the document.
    assert "IndexError" in caplog.text
    assert "SECRET-PATIENT-TEXT" not in caplog.text
