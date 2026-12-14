import base64
import json
import logging
import os
import re
from datetime import UTC, datetime

import boto3
import pytest
from botocore.exceptions import ClientError
from conftest import (
    AWS_ENV,
    NOTE_APPOINTMENT,
    approve,
    audio_note,
    create_patient,
    grant_both,
    patient,
    pdf_note,
    publish,
    put_file,
    stored_notes,
    therapist,
    upload,
    upload_body,
    written_note,
)

from notes import check_slot_id

NOTE_ID = r"\d{8}T\d{12}Z-[0-9a-f]{16}"


def owner_notes(client, patient_id: str) -> list[dict]:
    return client.get(f"/patients/{patient_id}/notes", headers=therapist()).json()


def patient_view(client, patient_id: str) -> list[dict]:
    response = client.get(f"/patients/{patient_id}/notes", headers=patient(patient_id))
    assert response.status_code == 200
    return response.json()


def get_note(client, patient_id: str, note_id: str):
    return client.get(f"/patients/{patient_id}/notes/{note_id}", headers=therapist())


def policy_of(form: dict) -> dict:
    return json.loads(base64.b64decode(form["fields"]["policy"]))


# --- the slot id check -------------------------------------------------------------------

# The same two lists, written identically, are in services/frontend/src/lib/therapist-text.test.ts
# (isSlotId): the browser check and the server check accept and reject exactly the same strings.
# fmt: off
VALID_SLOT_IDS = [
  "2026-12-01T07:00:00Z",
  "2026-12-14T08:00:00Z",
  "2028-02-29T08:00:00Z",
  "0001-01-01T00:00:00Z",
  "9999-12-31T23:59:59Z",
]
INVALID_SLOT_IDS = [
  "2026-02-29T08:00:00Z",
  "2026-02-30T08:00:00Z",
  "2026-04-31T08:00:00Z",
  "2026-12-14T24:00:00Z",
  "2026-12-14T23:60:00Z",
  "2026-12-14T23:59:60Z",
  "0000-01-01T00:00:00Z",
  "2026-13-45T08:00:00Z",
  "2026-12-14T08:00:00z",
  "2026-12-14T08:00:00+00:00",
  "2026-12-14T08:00Z",
  "2026-12-14T08:00:00.000Z",
  "2026-12-14T08:00:00Z\n",
  "",
]
# fmt: on


@pytest.mark.parametrize("value", VALID_SLOT_IDS)
def test_check_slot_id_accepts(value):
    assert check_slot_id(value) == value


@pytest.mark.parametrize("value", INVALID_SLOT_IDS)
def test_check_slot_id_rejects(value):
    with pytest.raises(ValueError):
        check_slot_id(value)


# --- written notes ----------------------------------------------------------------------


def test_written_note_with_a_valid_appointment_id_is_stored_linked(client, aws):
    patient_id = create_patient(client)
    response = client.post(
        f"/patients/{patient_id}/notes",
        json={"text": "synthetic note", "appointment_id": "2026-12-01T07:00:00Z"},
        headers=therapist(),
    )
    assert response.status_code == 201
    assert response.json()["appointment_id"] == "2026-12-01T07:00:00Z"
    assert stored_notes(aws)[0]["appointment_id"] == "2026-12-01T07:00:00Z"


@pytest.mark.parametrize("bad", ["", "tomorrow", "2026-12-01", "2026-13-45T07:00:00Z", 5])
def test_written_note_with_a_malformed_appointment_id_is_422(client, aws, bad):
    patient_id = create_patient(client)
    response = client.post(
        f"/patients/{patient_id}/notes",
        json={"text": "synthetic note", "appointment_id": bad},
        headers=therapist(),
    )
    assert response.status_code == 422
    assert stored_notes(aws) == []


@pytest.mark.parametrize("body", [{"text": "synthetic note"}, {"text": "synthetic note", "appointment_id": None}])
def test_written_summary_without_an_appointment_id_is_422(client, aws, body):
    # Decision 49: every new written summary is linked to one meeting. 422: invalid data.
    patient_id = create_patient(client)
    response = client.post(f"/patients/{patient_id}/notes", json=body, headers=therapist())
    assert response.status_code == 422
    assert stored_notes(aws) == []


def test_written_summary_with_an_unknown_meeting_is_accepted_format_only(client, aws):
    # Known limit: the format is checked, not that the meeting exists (no call to appointments-service).
    patient_id = create_patient(client)
    written_note(client, patient_id, appointment_id="2031-01-05T09:00:00Z")
    assert stored_notes(aws)[0]["appointment_id"] == "2031-01-05T09:00:00Z"


def test_an_existing_note_without_an_appointment_id_stays_readable_and_editable(client, aws):
    # A note saved before decision 49 has no link: it is still listed, read and edited, and stays unlinked.
    patient_id = create_patient(client)
    note_id = written_note(client, patient_id)
    item = stored_notes(aws)[0]
    aws.notes.put_item(Item={key: value for key, value in item.items() if key != "appointment_id"})

    listed = owner_notes(client, patient_id)
    edited = client.patch(f"/patients/{patient_id}/notes/{note_id}", json={"text": "synthetic edit"}, headers=therapist())

    assert [n["appointment_id"] for n in listed] == [None]
    assert get_note(client, patient_id, note_id).status_code == 200
    assert (edited.status_code, edited.json()["appointment_id"]) == (200, None)


def test_a_second_written_note_for_the_same_meeting_is_allowed(client, aws):
    patient_id = create_patient(client)
    for _ in range(2):
        response = client.post(
            f"/patients/{patient_id}/notes",
            json={"text": "synthetic note", "appointment_id": "2026-12-01T07:00:00Z"},
            headers=therapist(),
        )
        assert response.status_code == 201
    assert len(stored_notes(aws)) == 2


def test_written_note_is_created_approved(client, aws):
    patient_id = create_patient(client)
    response = client.post(
        f"/patients/{patient_id}/notes",
        json={"text": "synthetic note", "homework": "synthetic homework", "appointment_id": NOTE_APPOINTMENT},
        headers=therapist(),
    )
    assert response.status_code == 201
    note = response.json()
    assert re.fullmatch(NOTE_ID, note["note_id"])
    assert note == {
        "note_id": note["note_id"],
        "patient_id": patient_id,
        "type": "written",
        "status": "approved",
        "text": "synthetic note",
        "homework": "synthetic homework",
        "s3_key": None,
        "published": False,
        "from_brief": False,
        "appointment_id": NOTE_APPOINTMENT,
        "attempt": None,
        "failed_stage": None,
        "error_code": None,
        "files_deleted_at": None,
        "created_at": note["created_at"],
        "updated_at": note["created_at"],
        "edited_at": None,
    }
    assert get_note(client, patient_id, note["note_id"]).json() == note
    timestamp, random_part = note["note_id"].split("-")
    assert stored_notes(aws)[0]["sk"] == f"{timestamp}#{random_part}"


@pytest.mark.parametrize(
    "body",
    [
        {},
        {"appointment_id": NOTE_APPOINTMENT},
        {"text": "", "appointment_id": NOTE_APPOINTMENT},
        {"text": "x" * 20001, "appointment_id": NOTE_APPOINTMENT},
        {"text": "ok", "published": True, "appointment_id": NOTE_APPOINTMENT},
        {"text": "ok", "status": "draft", "appointment_id": NOTE_APPOINTMENT},
        {"text": "ok", "type": "audio", "appointment_id": NOTE_APPOINTMENT},
    ],
)
def test_invalid_written_note_returns_422(client, aws, body):
    patient_id = create_patient(client)
    response = client.post(f"/patients/{patient_id}/notes", json=body, headers=therapist())
    assert response.status_code == 422
    assert stored_notes(aws) == []


def test_note_list_is_in_creation_order(client):
    patient_id = create_patient(client)
    ids = [written_note(client, patient_id) for _ in range(5)]
    assert [note["note_id"] for note in owner_notes(client, patient_id)] == ids


def test_note_list_is_complete_beyond_one_dynamodb_page(client, aws):
    # DynamoDB returns at most 1 MB per query: five 300 KB items need two pages.
    patient_id = create_patient(client)
    written_note(client, patient_id)
    item = stored_notes(aws)[0]
    for number in range(5):
        aws.notes.put_item(Item={**item, "sk": f"{item['sk']}-{number}", "text": "x" * 300_000})
    assert len(owner_notes(client, patient_id)) == 6


@pytest.mark.parametrize(
    "note_id", ["unknown", "20260101T000000000000Z-0000000000000000", "x" * 2000, "a%23b"]
)
def test_unknown_note_returns_404(client, note_id):
    patient_id = create_patient(client)
    assert get_note(client, patient_id, note_id).status_code == 404
    assert approve(client, patient_id, note_id).status_code == 404
    assert publish(client, patient_id, note_id).status_code == 404


# --- publish and patient view -----------------------------------------------------------


def test_new_note_is_private_by_default(client):
    patient_id = create_patient(client)
    written_note(client, patient_id)
    pdf_note(client, patient_id)
    audio_note(client, patient_id)
    assert [note["published"] for note in owner_notes(client, patient_id)] == [False] * 3
    assert patient_view(client, patient_id) == []


def test_patient_sees_only_published_notes(client):
    patient_id = create_patient(client)
    shared = written_note(client, patient_id, "shared text")
    written_note(client, patient_id, "private text")
    pdf_note(client, patient_id)
    response = publish(client, patient_id, shared)
    assert response.status_code == 200
    assert response.json()["published"] is True
    seen = patient_view(client, patient_id)
    assert [(note["note_id"], note["text"]) for note in seen] == [(shared, "shared text")]
    assert len(owner_notes(client, patient_id)) == 3


def test_unpublished_note_disappears_from_patient(client):
    patient_id = create_patient(client)
    note_id = written_note(client, patient_id)
    publish(client, patient_id, note_id)
    assert len(patient_view(client, patient_id)) == 1
    response = publish(client, patient_id, note_id, published=False)
    assert response.status_code == 200
    assert patient_view(client, patient_id) == []


def test_unapproved_note_cannot_be_published(client, aws):
    patient_id = create_patient(client)
    note_id = written_note(client, patient_id)
    # No M2 route creates an unapproved written note; M7 drafts will be unapproved.
    aws.notes.update_item(
        Key={"patient_id": patient_id, "sk": stored_notes(aws)[0]["sk"]},
        UpdateExpression="SET #status = :draft",
        ExpressionAttributeNames={"#status": "status"},
        ExpressionAttributeValues={":draft": "draft"},
    )
    assert publish(client, patient_id, note_id).status_code == 409
    assert patient_view(client, patient_id) == []


def test_pdf_note_cannot_be_published(client, aws):
    patient_id = create_patient(client)
    note = pdf_note(client, patient_id)
    assert publish(client, patient_id, note["note_id"]).status_code == 409
    put_file(aws, note["s3_key"])
    assert approve(client, patient_id, note["note_id"]).status_code == 200
    assert publish(client, patient_id, note["note_id"]).status_code == 409
    assert patient_view(client, patient_id) == []


@pytest.mark.parametrize("value", ["true", 1, None])
def test_published_must_be_a_real_boolean(client, value):
    patient_id = create_patient(client)
    note_id = written_note(client, patient_id)
    assert publish(client, patient_id, note_id, published=value).status_code == 422
    assert patient_view(client, patient_id) == []


def test_patient_view_hides_file_keys(client, aws):
    patient_id = create_patient(client)
    note_id = written_note(client, patient_id)
    publish(client, patient_id, note_id)
    # Even a published item that somehow carries a file key must not expose it.
    aws.notes.update_item(
        Key={"patient_id": patient_id, "sk": stored_notes(aws)[0]["sk"]},
        UpdateExpression="SET s3_key = :key",
        ExpressionAttributeValues={":key": "pdf/secret/key.pdf"},
    )
    seen = patient_view(client, patient_id)
    assert set(seen[0]) == {"note_id", "patient_id", "type", "text", "homework", "created_at"}
    assert "pdf/secret/key.pdf" not in json.dumps(seen)


# --- approve ----------------------------------------------------------------------------


def test_approve_pdf_without_file_returns_409(client):
    patient_id = create_patient(client)
    note = pdf_note(client, patient_id)
    assert approve(client, patient_id, note["note_id"]).status_code == 409
    assert get_note(client, patient_id, note["note_id"]).json()["status"] == "uploaded"


def test_approve_pdf_with_file_makes_it_approved(client, aws):
    patient_id = create_patient(client)
    note = pdf_note(client, patient_id)
    assert note["status"] == "uploaded"
    put_file(aws, note["s3_key"])
    response = approve(client, patient_id, note["note_id"])
    assert response.status_code == 200
    assert response.json()["status"] == "approved"
    assert response.json()["published"] is False
    assert response.json()["updated_at"] > note["updated_at"]
    # Approving again changes nothing.
    again = approve(client, patient_id, note["note_id"])
    assert (again.status_code, again.json()) == (200, response.json())


def test_approve_written_note_returns_it_unchanged(client):
    patient_id = create_patient(client)
    note_id = written_note(client, patient_id)
    before = get_note(client, patient_id, note_id).json()
    response = approve(client, patient_id, note_id)
    assert (response.status_code, response.json()) == (200, before)


def test_s3_error_other_than_missing_file_is_not_reported_as_missing(client, monkeypatch):
    patient_id = create_patient(client)
    note = pdf_note(client, patient_id)

    def denied(**kwargs):
        raise ClientError({"Error": {"Code": "403", "Message": "Forbidden"}}, "HeadObject")

    monkeypatch.setattr(client.app.state.storage.client, "head_object", denied)
    with pytest.raises(ClientError):
        approve(client, patient_id, note["note_id"])


# --- uploads ----------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("kind", "content_type", "extension"),
    [
        ("pdf", "application/pdf", "pdf"),
        ("audio", "audio/mpeg", "mp3"),
        ("audio", "audio/mp4", "m4a"),
        ("audio", "audio/wav", "wav"),
        ("audio", "audio/webm", "webm"),
        ("audio", "audio/ogg", "ogg"),
        ("audio", "audio/x-m4a", "m4a"),
        ("audio", "audio/amr", "amr"),
    ],
)
def test_upload_key_is_server_generated(client, kind, content_type, extension):
    patient_id = create_patient(client)
    grant_both(client, patient_id)
    body = upload(client, patient_id, kind, content_type).json()
    note = body["note"]
    assert re.fullmatch(NOTE_ID, note["note_id"])
    assert note["s3_key"] == f"{kind}/{patient_id}/{note['note_id']}.{extension}"
    assert body["upload"]["fields"]["key"] == note["s3_key"]
    conditions = policy_of(body["upload"])["conditions"]
    assert {"key": note["s3_key"]} in conditions
    assert {"bucket": AWS_ENV["FILES_BUCKET"]} in conditions
    assert not [c for c in conditions if isinstance(c, list) and c[0] == "starts-with"]
    # No way to send a file name or key.
    for extra in ({"filename": "../../etc.pdf"}, {"s3_key": "pdf/other/x.pdf"}):
        response = client.post(
            f"/patients/{patient_id}/notes/upload",
            json={**upload_body(kind, content_type), **extra},
            headers=therapist(),
        )
        assert response.status_code == 422


@pytest.mark.parametrize(
    ("kind", "content_type"),
    [
        ("pdf", "text/html"),
        ("pdf", "audio/mpeg"),
        ("audio", "application/pdf"),
        ("audio", "video/mp4"),
        ("audio", "audio/*"),
        ("written", "application/pdf"),
    ],
)
def test_disallowed_content_type_returns_422(client, aws, kind, content_type):
    patient_id = create_patient(client)
    grant_both(client, patient_id)
    assert upload(client, patient_id, kind, content_type).status_code == 422
    assert stored_notes(aws) == []


@pytest.mark.parametrize(
    ("kind", "content_type", "setting", "limit"),
    [
        ("pdf", "application/pdf", "MAX_PDF_BYTES", 1111),
        ("audio", "audio/mpeg", "MAX_AUDIO_BYTES", 2222),
    ],
)
def test_upload_policy_limits_size(monkeypatch, kind, content_type, setting, limit):
    from fastapi.testclient import TestClient

    from main import create_app

    monkeypatch.setenv(setting, str(limit))
    monkeypatch.setenv("UPLOAD_URL_TTL_SECONDS", "300")
    with TestClient(create_app()) as client:
        patient_id = create_patient(client)
        grant_both(client, patient_id)
        before = datetime.now(UTC)
        form = upload(client, patient_id, kind, content_type).json()["upload"]
    policy = policy_of(form)
    assert ["content-length-range", 1, limit] in policy["conditions"]
    assert {"Content-Type": content_type} in policy["conditions"]
    assert form["fields"]["x-amz-algorithm"] == "AWS4-HMAC-SHA256"
    expires = datetime.strptime(policy["expiration"], "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=UTC)
    assert 298 <= (expires - before).total_seconds() <= 301


# --- hygiene ----------------------------------------------------------------------------


def test_patient_text_never_logged(client, aws, caplog, capsys):
    secrets = ("ZZNAME", "ZZEVENT", "ZZTOPIC", "ZZAPPROACH", "ZZTEXT", "ZZHOMEWORK")
    with caplog.at_level(logging.DEBUG):
        patient_id = create_patient(
            client,
            display_name="ZZNAME",
            index_event="ZZEVENT",
            focus_topics=["ZZTOPIC"],
            treatment_approaches=["ZZAPPROACH"],
        )
        response = client.post(
            f"/patients/{patient_id}/notes",
            json={"text": "ZZTEXT", "homework": "ZZHOMEWORK", "appointment_id": NOTE_APPOINTMENT},
            headers=therapist(),
        )
        note_id = response.json()["note_id"]
        publish(client, patient_id, note_id)
        for path in ("/patients", f"/patients/{patient_id}", f"/patients/{patient_id}/notes"):
            assert client.get(path, headers=therapist()).status_code == 200
        patient_view(client, patient_id)
        get_note(client, patient_id, note_id)
        grant_both(client, patient_id)
        upload(client, patient_id, "audio", "audio/mpeg")
        # Rejected requests must not log the input either.
        client.post(f"/patients/{patient_id}/notes", json={"text": "ZZTEXT", "appointment_id": NOTE_APPOINTMENT, "x": 1}, headers=therapist())
    output = caplog.text + "".join(capsys.readouterr())
    for secret in secrets:
        assert secret not in output


def test_tests_use_fake_aws_credentials(aws):
    # Two layers: conftest's fake keys outside moto, moto's own placeholder inside it.
    assert aws.key_before_moto == "testing"
    assert boto3.session.Session().get_credentials().access_key == "FOOBARKEY"
    assert os.environ["AWS_SHARED_CREDENTIALS_FILE"] == os.devnull
    assert os.environ["AWS_CONFIG_FILE"] == os.devnull
    assert "AWS_PROFILE" not in os.environ
