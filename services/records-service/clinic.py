"""The clinic handbook files: the therapist's list, upload, download and delete, and the handbook
set for ai-service. A shared collection of procedures, never patient data.

The index is updated before a file is removed, and a file is removed only when ai-service accepts
the set without it. A new file is kept only when ai-service accepts the set with it. Neither the
browser nor a log sees a document's text.
"""

import hmac
from typing import Literal
from urllib.parse import unquote

from fastapi import Depends, FastAPI, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

import clinic_messages as messages
from access import THERAPIST_ONLY
from auth import Principal, require_role
from clinic_files import (
    CONTENT_TYPES,
    NAME,
    PLAIN_ID,
    ClinicFile,
    document_set,
    download_content_type,
    download_disposition,
    extension,
    file_id,
    key_for,
    list_files,
    metadata_for,
    read_text,
    stem,
    stored_content_type,
)
from handbook_client import HandbookRejected, HandbookUnavailable


class NewFile(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: str
    content_type: Literal["text/markdown", "text/plain"]
    title: str = Field(min_length=1, max_length=200)
    version: str = Field(min_length=1, max_length=20)

    @field_validator("name")
    @classmethod
    def check_name(cls, value: str) -> str:
        if not NAME.fullmatch(value):
            raise ValueError("name")
        return value

    @model_validator(mode="after")
    def check_type(self) -> "NewFile":
        if CONTENT_TYPES[extension(self.name)] != self.content_type:
            raise ValueError("content_type")
        return self


class FileOut(BaseModel):
    id: str
    name: str
    title: str
    version: str
    size: int
    uploaded_at: str
    uploaded_by: str

    @classmethod
    def of(cls, item: ClinicFile) -> "FileOut":
        return cls(
            id=item.id,
            name=item.name,
            title=item.title,
            version=item.version,
            size=item.size,
            uploaded_at=item.uploaded_at,
            uploaded_by=item.uploaded_by,
        )


def require_handbook_secret(request: Request) -> None:
    """401 unless X-Service-Secret is the handbook secret. A user token is never looked at."""
    configured = request.app.state.settings.handbook_service_secret
    expected = configured.get_secret_value().encode() if configured else b""
    # Header bytes arrive decoded as latin-1.
    sent = request.headers.get("x-service-secret", "").encode("latin-1")
    if not expected or not hmac.compare_digest(sent, expected):
        raise HTTPException(401, "Not authenticated")


def _refusal(detail: str) -> str:
    """ai-service's own fixed message when it is one of ours, else a generic one."""
    return detail if detail in messages.AI_REJECTIONS else messages.GENERIC_REFUSAL


def _known_id(file: str) -> str:
    if not PLAIN_ID.fullmatch(file):
        raise HTTPException(404, messages.NOT_FOUND)
    return file


def _must_exist(request: Request, file: str) -> None:
    if request.app.state.storage.head(key_for(file)) is None:
        raise HTTPException(404, messages.NOT_FOUND)


def add_clinic_routes(app: FastAPI) -> None:
    @app.get("/clinic/files", dependencies=THERAPIST_ONLY)
    def list_all(request: Request) -> list[FileOut]:
        return [FileOut.of(item) for item in list_files(request.app.state.storage)]

    @app.post("/clinic/files", status_code=201)
    def create_upload(
        body: NewFile,
        request: Request,
        principal: Principal = Depends(require_role("therapist")),
    ) -> dict:
        storage = request.app.state.storage
        settings = request.app.state.settings
        existing = list_files(storage)
        if len(existing) >= settings.handbook_max_files:
            raise HTTPException(422, messages.TOO_MANY_FILES_HERE)
        if any(stem(item.name) == stem(body.name) for item in existing):
            raise HTTPException(409, messages.NAME_TAKEN)
        new_id = file_id(body.name)
        if storage.head(key_for(new_id)) is not None:
            raise HTTPException(409, messages.NAME_TAKEN)
        form = storage.upload_form(
            key_for(new_id),
            stored_content_type(body.content_type),
            settings.handbook_max_file_bytes,
            metadata_for(body.name, body.title, body.version, principal.user_id),
        )
        return {"id": new_id, "name": body.name, "upload": {"url": form["url"], "fields": form["fields"]}}

    @app.post("/clinic/files/{file}/finished", dependencies=THERAPIST_ONLY)
    def upload_finished(file: str, request: Request) -> FileOut:
        file = _known_id(file)
        storage = request.app.state.storage
        settings = request.app.state.settings
        if storage.head(key_for(file)) is None:
            raise HTTPException(409, messages.UPLOAD_NOT_DONE)
        files = list_files(storage)
        target = next((item for item in files if item.id == file), None)
        if target is None:  # the object has no metadata: it was not written by this service
            raise HTTPException(409, messages.UPLOAD_NOT_DONE)
        # From here a refusal removes the new file, so the store keeps only what the index has.
        if len(files) > settings.handbook_max_files:
            storage.delete(key_for(file))
            raise HTTPException(422, messages.TOO_MANY_FILES_HERE)
        if target.size > settings.handbook_max_file_bytes:
            storage.delete(key_for(file))
            raise HTTPException(422, messages.FILE_TOO_LARGE_HERE)
        if read_text(storage, file) is None:
            storage.delete(key_for(file))
            raise HTTPException(422, messages.NOT_TEXT)
        try:
            request.app.state.handbook.replace(document_set(storage, files))
        except HandbookRejected as error:
            storage.delete(key_for(file))
            raise HTTPException(422, _refusal(error.detail)) from None
        except HandbookUnavailable:
            storage.delete(key_for(file))
            raise HTTPException(502, messages.INDEX_UNAVAILABLE) from None
        return FileOut.of(target)

    @app.delete("/clinic/files/{file}", dependencies=THERAPIST_ONLY)
    def delete_file(file: str, request: Request) -> dict:
        file = _known_id(file)
        _must_exist(request, file)
        storage = request.app.state.storage
        files = list_files(storage)
        if not any(item.id != file for item in files):
            raise HTTPException(409, messages.LAST_FILE)
        # The index first, without the file. If ai-service refuses, the file stays.
        try:
            request.app.state.handbook.replace(document_set(storage, files, skip=file))
        except HandbookRejected as error:
            raise HTTPException(422, _refusal(error.detail)) from None
        except HandbookUnavailable:
            raise HTTPException(502, messages.INDEX_UNAVAILABLE) from None
        storage.delete(key_for(file))
        return {"id": file, "deleted": True}

    @app.get("/clinic/files/{file}/download", dependencies=THERAPIST_ONLY)
    def download(file: str, request: Request) -> dict:
        file = _known_id(file)
        storage = request.app.state.storage
        found = storage.head(key_for(file))
        if found is None:
            raise HTTPException(404, messages.NOT_FOUND)
        name = unquote(found["metadata"].get("name", "")) or file
        return {
            "url": storage.download_url(
                key_for(file),
                content_type=download_content_type(name),
                disposition=download_disposition(name),
            ),
            "expires_in_seconds": request.app.state.settings.download_url_ttl_seconds,
        }

    @app.get("/clinic/index", dependencies=THERAPIST_ONLY)
    def index_status(request: Request) -> dict:
        try:
            return request.app.state.handbook.status()
        except HandbookUnavailable:
            raise HTTPException(502, messages.INDEX_STATUS_UNAVAILABLE) from None

    @app.get("/internal/handbook/documents", dependencies=[Depends(require_handbook_secret)])
    def handbook_documents(request: Request) -> dict:
        storage = request.app.state.storage
        return {"documents": document_set(storage, list_files(storage))}
