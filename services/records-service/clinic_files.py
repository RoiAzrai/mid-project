"""The clinic handbook files in S3, and the set of documents ai-service indexes.

Nothing here logs a name or a text. A file's key is plain (letters, digits, `.`, `_`, `-`); its
display name, title, version and uploader are in the object's metadata, percent-encoded because
S3 metadata is ASCII. A file without a title or a version is not part of the set.
"""

import hashlib
import re
from dataclasses import dataclass
from urllib.parse import quote, unquote

from storage import Storage

PREFIX = "clinic/handbook/"
# The text of a PDF, extracted when it is uploaded. Not under PREFIX, so it is never listed as a file.
TEXT_PREFIX = "clinic/handbook-text/"
# A name ends in .md, .txt or .pdf, and is 96 characters at most before it.
NAME = re.compile(r"[^/\\\x00-\x1f]{1,96}\.(md|txt|pdf)")
PLAIN_ID = re.compile(r"[A-Za-z0-9._-]{1,100}")
# The content type of each extension, as the browser sends it in the upload form.
PDF_CONTENT_TYPE = "application/pdf"
CONTENT_TYPES = {".md": "text/markdown", ".txt": "text/plain", ".pdf": PDF_CONTENT_TYPE}


def is_pdf(name: str) -> bool:
    return name.endswith(".pdf")


def stored_content_type(content_type: str) -> str:
    """The content type S3 keeps for a new file: the UTF-8 text type, so a browser shows the Hebrew right.
    A PDF keeps its own type: it is binary, not text."""
    if content_type == PDF_CONTENT_TYPE:
        return content_type
    return f"{content_type}; charset=utf-8"


def download_content_type(name: str) -> str:
    """The content type of a download, from the extension. text/plain when the extension is unknown."""
    base = next((kind for ext, kind in CONTENT_TYPES.items() if name.lower().endswith(ext)), "text/plain")
    return stored_content_type(base)


def download_disposition(name: str) -> str:
    """Attachment, so the browser saves the file. The ASCII fallback is for old clients; filename* keeps the
    Hebrew name (RFC 6266 / RFC 5987)."""
    fallback = "".join(ch if 32 <= ord(ch) < 127 and ch not in '"\\;' else "_" for ch in name) or "download"
    return f"attachment; filename=\"{fallback}\"; filename*=UTF-8''{quote(name, safe='')}"


def extension(name: str) -> str:
    return name[name.rindex(".") :]


def stem(name: str) -> str:
    return name[: name.rindex(".")].casefold()


def file_id(name: str) -> str:
    """The id in S3 keys and in the URLs: the name itself when it is plain, else a hash of it."""
    if PLAIN_ID.fullmatch(name):
        return name
    return f"file-{hashlib.sha256(name.encode('utf-8')).hexdigest()[:16]}{extension(name)}"


def key_for(name_or_id: str) -> str:
    return PREFIX + name_or_id


def text_key_for(file_id_: str) -> str:
    """Where the markdown text of a PDF is kept, beside the PDF's own key."""
    return TEXT_PREFIX + file_id_ + ".md"


def encode(value: str) -> str:
    return quote(value, safe="")


def metadata_for(name: str, title: str, version: str, uploaded_by: str) -> dict[str, str]:
    return {
        "name": encode(name),
        "title": encode(title),
        "version": encode(version),
        "uploaded-by": encode(uploaded_by),
    }


@dataclass(frozen=True)
class ClinicFile:
    id: str
    name: str
    title: str
    version: str
    size: int
    uploaded_at: str
    uploaded_by: str


def list_files(storage: Storage) -> list[ClinicFile]:
    """Every file with its metadata, by id. A file whose title or version is missing is left out."""
    files = []
    for key in sorted(storage.list_keys(PREFIX)):
        found = storage.head(key)
        if found is None:
            continue
        meta = found["metadata"]
        if "name" not in meta or "title" not in meta or "version" not in meta:
            continue
        files.append(
            ClinicFile(
                id=key.removeprefix(PREFIX),
                name=unquote(meta["name"]),
                title=unquote(meta["title"]),
                version=unquote(meta["version"]),
                size=found["size"],
                uploaded_at=found["modified"].isoformat(),
                uploaded_by=unquote(meta.get("uploaded-by", "")),
            )
        )
    return files


def document_set(storage: Storage, files: list[ClinicFile], skip: str | None = None) -> list[dict]:
    """The documents ai-service indexes: every listed file, except `skip`. A file that is not UTF-8
    text is left out, and its key is logged by the caller, never its text."""
    documents = []
    for item in files:
        if item.id == skip:
            continue
        if is_pdf(item.name):
            # ai-service takes only .md and .txt names; the header inside the text carries the doc_id.
            data = storage.read(text_key_for(item.id))
            if data is None:
                continue
            name, text = item.name.rsplit(".", 1)[0] + ".md", data.decode("utf-8")
        else:
            text = read_text(storage, item.id)
            if text is None:
                continue
            name = item.name
        documents.append({"name": name, "text": text, "title": item.title, "version": item.version})
    return documents


def read_text(storage: Storage, file_id_: str) -> str | None:
    """The file as text, or None when it is missing or not UTF-8."""
    data = storage.read(key_for(file_id_))
    if data is None:
        return None
    try:
        return data.decode("utf-8")
    except UnicodeDecodeError:
        return None
