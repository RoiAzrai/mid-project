"""Session recordings: upload per appointment, upload finished, transcript, playback, approve, publish.

The states the poller will produce (summarizing, draft, failed) are written straight to the table.
"""

import json
import logging
from datetime import UTC, datetime, timedelta
from urllib.parse import parse_qs, urlsplit

import pytest
from conftest import (
    APPOINTMENT,
    OTHER_APPOINTMENT,
    approve,
    audio_note,
    create_patient,
    grant_both,
    patient,
    pdf_note,
    publish,
    put_file,
    set_consent,
    stored_notes,
    therapist,
    upload,
    upload_body,
    written_note,
)
from fastapi.testclient import TestClient
from test_consent import cancel_transaction

from transcript import speaker_turns

SIDES = ["patient", "therapist"]
UNAPPROVED = ["uploaded", "transcribing", "summarizing", "draft", "failed", "withdrawn"]


def url(patient_id: str, note_id: str, action: str = "") -> str:
    return f"/patients/{patient_id}/notes/{note_id}" + (f"/{action}" if action else "")


def get_note(client, patient_id: str, note_id: str) -> dict:
    return client.get(url(patient_id, note_id), headers=therapist()).json()


def finish_upload(client, patient_id: str, note_id: str, headers: dict | None = None):
    return client.post(url(patient_id, note_id, "uploaded"), headers=headers or therapist())


def read_transcript(client, patient_id: str, note_id: str, headers: dict | None = None):
    return client.get(url(patient_id, note_id, "transcript"), headers=headers or therapist())


def audio_url(client, patient_id: str, note_id: str, headers: dict | None = None):
    return client.get(url(patient_id, note_id, "audio-url"), headers=headers or therapist())


def stored(aws, note_id: str) -> dict:
    return next(item for item in stored_notes(aws) if item["note_id"] == note_id)


def set_attributes(aws, note: dict, **attributes) -> None:
    item = stored(aws, note["note_id"])
    aws.notes.put_item(Item={**item, **attributes})


def withdraw(client, patient_id: str, side: str, status: int = 200) -> None:
    headers = patient(patient_id) if side == "patient" else therapist()
    assert set_consent(client, patient_id, headers, consent=False).status_code == status


def word(speaker: int, content: str, start: str) -> dict:
    return {
        "type": "pronunciation",
        "speaker_label": f"spk_{speaker - 1}",
        "start_time": start,
        "end_time": start,
        "alternatives": [{"confidence": "1.0", "content": content}],
    }


def mark(speaker: int, content: str) -> dict:
    """Transcribe gives punctuation a speaker but no times."""
    return {
        "type": "punctuation",
        "speaker_label": f"spk_{speaker - 1}",
        "alternatives": [{"confidence": "0.0", "content": content}],
    }


def transcribe_output(*items: dict) -> dict:
    return {"jobName": "therabrief-x", "status": "COMPLETED", "results": {"items": list(items)}}


def put_transcript(aws, note: dict, *items: dict) -> str:
    key = f"transcripts/{note['patient_id']}/{note['note_id']}/1.json"
    aws.s3.put_object(Bucket=aws.bucket, Key=key, Body=json.dumps(transcribe_output(*items)).encode())
    set_attributes(aws, note, transcript_key=key)
    return key


@pytest.fixture
def recording(client, aws) -> tuple[str, dict]:
    """A patient with both consents and one audio note whose file is in S3."""
    patient_id = create_patient(client)
    note = audio_note(client, patient_id)
    put_file(aws, note["s3_key"])
    return patient_id, note


@pytest.fixture
def draft(client, aws, recording) -> tuple[str, dict]:
    patient_id, note = recording
    set_attributes(aws, note, status="draft", text="synthetic summary", homework="task one\ntask two")
    return patient_id, note


# --- upload per appointment -------------------------------------------------------------


def test_new_recording_is_linked_to_the_appointment(client):
    patient_id = create_patient(client)
    note = audio_note(client, patient_id)
    assert (note["appointment_id"], note["attempt"]) == (APPOINTMENT, 1)
    assert (note["failed_stage"], note["error_code"], note["files_deleted_at"]) == (None,) * 3
    assert get_note(client, patient_id, note["note_id"]) == note


def test_audio_upload_without_appointment_is_rejected(client, aws):
    patient_id = create_patient(client)
    grant_both(client, patient_id)
    response = client.post(
        f"/patients/{patient_id}/notes/upload",
        json={"type": "audio", "content_type": "audio/mpeg"},
        headers=therapist(),
    )
    assert response.status_code == 422
    assert stored_notes(aws) == []


def test_pdf_upload_with_appointment_is_rejected(client, aws):
    response = client.post(
        f"/patients/{create_patient(client)}/notes/upload",
        json={"type": "pdf", "content_type": "application/pdf", "appointment_id": APPOINTMENT},
        headers=therapist(),
    )
    assert response.status_code == 422
    assert stored_notes(aws) == []


@pytest.mark.parametrize(
    "appointment_id",
    [
        "",
        "next week",
        "2026-12-01",
        "2026-12-01T07:00:00",
        "2026-12-01T09:00:00+02:00",
        "2026-12-1T7:00:00Z",
        "2026-13-01T07:00:00Z",
        "2026-12-01T07:00:00Z\n",
        20261201,
    ],
)
def test_appointment_id_must_be_a_slot_id(client, aws, appointment_id):
    patient_id = create_patient(client)
    grant_both(client, patient_id)
    response = client.post(
        f"/patients/{patient_id}/notes/upload",
        json=upload_body("audio", "audio/mpeg", appointment_id),
        headers=therapist(),
    )
    assert response.status_code == 422
    assert stored_notes(aws) == []


def test_second_recording_for_an_appointment_is_rejected(client, aws):
    patient_id = create_patient(client)
    audio_note(client, patient_id)
    response = upload(client, patient_id, "audio", "audio/wav")
    assert response.status_code == 409
    assert "upload" not in response.json()
    assert len(stored_notes(aws)) == 1
    # Another appointment, and another patient's recording at the same time, are fine.
    grant_both(client, patient_id, OTHER_APPOINTMENT)
    other = upload(client, patient_id, "audio", "audio/mpeg", appointment_id=OTHER_APPOINTMENT)
    assert other.status_code == 201
    assert audio_note(client, create_patient(client))["appointment_id"] == APPOINTMENT


def test_linked_written_note_does_not_block_a_recording_of_that_meeting(client, aws):
    patient_id = create_patient(client)
    grant_both(client, patient_id)
    response = client.post(
        f"/patients/{patient_id}/notes",
        json={"text": "synthetic note", "appointment_id": APPOINTMENT},
        headers=therapist(),
    )
    assert response.status_code == 201
    assert upload(client, patient_id, "audio", "audio/mpeg").status_code == 201


@pytest.mark.parametrize("status", ["transcribing", "summarizing", "draft", "approved"])
def test_processed_recording_keeps_its_appointment(client, aws, status):
    patient_id = create_patient(client)
    # No file and an old form: the status alone holds the appointment.
    set_attributes(aws, audio_note(client, patient_id), status=status, created_at=an_hour_ago())
    assert upload(client, patient_id, "audio", "audio/mpeg").status_code == 409


@pytest.mark.parametrize("status", ["failed", "withdrawn"])
def test_failed_or_withdrawn_recording_frees_the_appointment(client, aws, status):
    patient_id = create_patient(client)
    note = audio_note(client, patient_id)
    put_file(aws, note["s3_key"])
    set_attributes(aws, note, status=status)
    assert upload(client, patient_id, "audio", "audio/mpeg").status_code == 201


def an_hour_ago() -> str:
    return (datetime.now(UTC) - timedelta(hours=1)).isoformat(timespec="microseconds")


def test_upload_that_never_happened_does_not_block_the_appointment(client, aws):
    patient_id = create_patient(client)
    set_attributes(aws, audio_note(client, patient_id), created_at=an_hour_ago())
    assert upload(client, patient_id, "audio", "audio/mpeg").status_code == 201


def test_uploaded_file_blocks_the_appointment_after_the_form_expired(client, aws):
    patient_id = create_patient(client)
    note = audio_note(client, patient_id)
    put_file(aws, note["s3_key"])
    set_attributes(aws, note, created_at=an_hour_ago())
    assert upload(client, patient_id, "audio", "audio/mpeg").status_code == 409


# --- upload finished --------------------------------------------------------------------


def test_upload_complete_starts_transcribing(client, aws, recording):
    patient_id, note = recording
    response = finish_upload(client, patient_id, note["note_id"])
    assert response.status_code == 200
    body = response.json()
    assert (body["status"], body["attempt"]) == ("transcribing", 1)
    assert body["updated_at"] > note["updated_at"]
    # Poller state is stored, and never returned.
    item = stored(aws, note["note_id"])
    assert item["processing"] == "1"
    assert note["updated_at"] < item["stage_started_at"] <= body["updated_at"]
    assert not {"processing", "stage_started_at"} & set(body)


def test_repeated_upload_complete_returns_the_note_unchanged(client, aws, recording):
    patient_id, note = recording
    first = finish_upload(client, patient_id, note["note_id"])
    before = stored(aws, note["note_id"])
    again = finish_upload(client, patient_id, note["note_id"])
    assert (again.status_code, again.json()) == (200, first.json())
    assert stored(aws, note["note_id"]) == before


def test_two_upload_completes_at_once_both_succeed(client, aws, recording, monkeypatch):
    patient_id, note = recording
    storage = client.app.state.storage
    exists = storage.exists

    def other_request_wins(key):
        set_attributes(aws, note, status="transcribing")
        return exists(key)

    monkeypatch.setattr(storage, "exists", other_request_wins)
    response = finish_upload(client, patient_id, note["note_id"])
    assert (response.status_code, response.json()["status"]) == (200, "transcribing")
    assert "stage_started_at" not in stored(aws, note["note_id"])


def test_upload_complete_without_a_file_returns_409(client, aws):
    patient_id = create_patient(client)
    note = audio_note(client, patient_id)
    assert finish_upload(client, patient_id, note["note_id"]).status_code == 409
    assert stored(aws, note["note_id"])["status"] == "uploaded"


@pytest.mark.parametrize("status", ["summarizing", "draft", "approved", "failed", "withdrawn"])
def test_upload_complete_from_another_status_returns_409(client, aws, recording, status):
    patient_id, note = recording
    set_attributes(aws, note, status=status)
    assert finish_upload(client, patient_id, note["note_id"]).status_code == 409
    assert stored(aws, note["note_id"])["status"] == status


def test_upload_complete_is_only_for_recordings(client, aws):
    patient_id = create_patient(client)
    pdf = pdf_note(client, patient_id)
    put_file(aws, pdf["s3_key"])
    for note_id in (pdf["note_id"], written_note(client, patient_id)):
        assert finish_upload(client, patient_id, note_id).status_code == 409
    assert {item["status"] for item in stored_notes(aws)} == {"uploaded", "approved"}


@pytest.mark.parametrize("side", SIDES)
def test_upload_complete_after_withdrawal_is_rejected(client, aws, recording, side):
    patient_id, note = recording
    withdraw(client, patient_id, side)
    assert finish_upload(client, patient_id, note["note_id"]).status_code == 409
    item = stored(aws, note["note_id"])
    # Withdrawn, and in the poller's index only to be deleted.
    assert (item["status"], item["cleanup_pending"]) == ("withdrawn", True)
    assert "stage_started_at" not in item


@pytest.mark.parametrize("side", SIDES)
def test_upload_complete_racing_withdrawal_is_rejected(client, aws, recording, monkeypatch, side):
    patient_id, note = recording
    storage = client.app.state.storage
    exists = storage.exists

    def withdraw_then_check(key):
        withdraw(client, patient_id, side)
        return exists(key)

    monkeypatch.setattr(storage, "exists", withdraw_then_check)
    assert finish_upload(client, patient_id, note["note_id"]).status_code == 409
    assert stored(aws, note["note_id"])["status"] == "withdrawn"


def test_approve_that_loses_a_race_returns_409(client, aws, draft, monkeypatch):
    patient_id, note = draft
    find = client.app.state.db.get_note

    def read_then_withdraw(patient_id, sk):
        item = find(patient_id, sk)
        set_attributes(aws, note, status="withdrawn")
        return item

    monkeypatch.setattr(client.app.state.db, "get_note", read_then_withdraw)
    assert approve(client, patient_id, note["note_id"]).status_code == 409
    assert stored(aws, note["note_id"])["status"] == "withdrawn"


def test_upload_complete_transaction_conflict_returns_409(client, aws, recording, monkeypatch):
    patient_id, note = recording
    cancel_transaction(client, monkeypatch, "None", "TransactionConflict")
    response = finish_upload(client, patient_id, note["note_id"])
    assert response.status_code == 409
    assert "consent is required" not in response.json()["detail"]
    assert stored(aws, note["note_id"])["status"] == "uploaded"


def test_upload_complete_other_cancellation_stays_500(client, recording, monkeypatch):
    patient_id, note = recording
    cancel_transaction(client, monkeypatch, "None", "ThrottlingError")
    unraised = TestClient(client.app, raise_server_exceptions=False)
    assert finish_upload(unraised, patient_id, note["note_id"]).status_code == 500


# --- approve and publish ----------------------------------------------------------------


def test_approve_audio_draft(client, aws, draft):
    patient_id, note = draft
    response = approve(client, patient_id, note["note_id"])
    assert response.status_code == 200
    body = response.json()
    assert (body["status"], body["published"]) == ("approved", False)
    assert (body["text"], body["homework"]) == ("synthetic summary", "task one\ntask two")
    again = approve(client, patient_id, note["note_id"])
    assert (again.status_code, again.json()) == (200, body)


@pytest.mark.parametrize("status", ["uploaded", "transcribing", "summarizing", "failed", "withdrawn"])
def test_only_a_draft_recording_can_be_approved(client, aws, recording, status):
    patient_id, note = recording
    set_attributes(aws, note, status=status)
    assert approve(client, patient_id, note["note_id"]).status_code == 409
    assert stored(aws, note["note_id"])["status"] == status


@pytest.mark.parametrize("side", SIDES)
def test_approve_and_publish_do_not_depend_on_consent(client, aws, draft, side):
    patient_id, note = draft
    # Not reachable through the API once confirmed: written straight to the table.
    aws.patients.update_item(
        Key={"therapist_id": "dev-t1", "patient_id": patient_id},
        UpdateExpression="SET consents.#slot.#side = :no",
        ExpressionAttributeNames={"#slot": APPOINTMENT, "#side": side},
        ExpressionAttributeValues={":no": False},
    )
    assert approve(client, patient_id, note["note_id"]).status_code == 200
    assert publish(client, patient_id, note["note_id"]).status_code == 200


@pytest.mark.parametrize("status", ["transcribing", "summarizing", "draft", "approved", "failed"])
def test_confirmed_recording_stays_served_after_a_refused_withdrawal(client, aws, recording, status):
    patient_id, note = recording
    assert finish_upload(client, patient_id, note["note_id"]).status_code == 200
    put_transcript(aws, note, word(1, "one", "0.0"))
    set_attributes(aws, note, status=status, text="synthetic summary")
    before = stored(aws, note["note_id"])
    withdraw(client, patient_id, "patient", status=409)
    assert stored(aws, note["note_id"]) == before
    assert audio_url(client, patient_id, note["note_id"]).status_code == 200
    assert read_transcript(client, patient_id, note["note_id"]).status_code == 200


@pytest.mark.parametrize("status", UNAPPROVED)
def test_unapproved_audio_cannot_be_published(client, aws, recording, status):
    patient_id, note = recording
    set_attributes(aws, note, status=status)
    assert publish(client, patient_id, note["note_id"]).status_code == 409
    assert stored(aws, note["note_id"])["published"] is False


def patient_view(client, patient_id: str) -> list[dict]:
    response = client.get(f"/patients/{patient_id}/notes", headers=patient(patient_id))
    assert response.status_code == 200
    return response.json()


def test_patient_sees_audio_summary_only_when_approved_and_published(client, draft):
    patient_id, note = draft
    assert publish(client, patient_id, note["note_id"]).status_code == 409
    assert patient_view(client, patient_id) == []
    assert approve(client, patient_id, note["note_id"]).status_code == 200
    assert patient_view(client, patient_id) == []
    assert publish(client, patient_id, note["note_id"]).status_code == 200
    seen = patient_view(client, patient_id)
    assert [(item["type"], item["text"], item["homework"]) for item in seen] == [
        ("audio", "synthetic summary", "task one\ntask two")
    ]
    assert publish(client, patient_id, note["note_id"], published=False).status_code == 200
    assert patient_view(client, patient_id) == []


def test_patient_note_has_no_transcript_or_file_key(client, aws, draft):
    patient_id, note = draft
    key = put_transcript(aws, note, word(1, "ZZWORD", "0.0"))
    approve(client, patient_id, note["note_id"])
    publish(client, patient_id, note["note_id"])
    seen = patient_view(client, patient_id)
    assert set(seen[0]) == {"note_id", "patient_id", "type", "text", "homework", "created_at"}
    for hidden in (key, note["s3_key"], APPOINTMENT, "ZZWORD"):
        assert hidden not in json.dumps(seen)


# --- transcript -------------------------------------------------------------------------


def test_speaker_turns_group_consecutive_words_of_a_speaker():
    output = transcribe_output(
        word(1, "שלום", "0.5"),
        mark(1, ","),
        word(1, "מה", "1.1"),
        word(1, "נשמע", "1.4"),
        mark(1, "?"),
        word(2, "בסדר", "3.25"),
        mark(2, "."),
        word(1, "יופי", "5.0"),
    )
    assert speaker_turns(output) == [
        {"speaker": 1, "start_seconds": 0.5, "text": "שלום, מה נשמע?"},
        {"speaker": 2, "start_seconds": 3.25, "text": "בסדר."},
        {"speaker": 1, "start_seconds": 5.0, "text": "יופי"},
    ]


def test_speaker_turns_of_a_silent_recording_are_empty():
    assert speaker_turns(transcribe_output()) == []


def test_owner_reads_the_transcript(client, aws, draft):
    patient_id, note = draft
    put_transcript(aws, note, word(1, "one", "0.0"), mark(1, "."), word(2, "two", "2.5"))
    response = read_transcript(client, patient_id, note["note_id"])
    assert response.status_code == 200
    assert response.json() == {
        "note_id": note["note_id"],
        "segments": [
            {"speaker": 1, "start_seconds": 0.0, "text": "one."},
            {"speaker": 2, "start_seconds": 2.5, "text": "two"},
        ],
    }


def test_transcript_not_ready_or_not_a_recording_returns_409(client, recording):
    patient_id, note = recording
    for note_id in (
        note["note_id"],
        pdf_note(client, patient_id)["note_id"],
        written_note(client, patient_id),
    ):
        assert read_transcript(client, patient_id, note_id).status_code == 409


def test_deleted_transcript_returns_409(client, aws, draft):
    patient_id, note = draft
    aws.s3.delete_object(Bucket=aws.bucket, Key=put_transcript(aws, note, word(1, "one", "0.0")))
    assert read_transcript(client, patient_id, note["note_id"]).status_code == 409


# --- playback ---------------------------------------------------------------------------


@pytest.mark.parametrize("ttl", [None, 60])
def test_owner_gets_a_short_lived_audio_url(monkeypatch, aws, ttl):
    from main import create_app

    if ttl:
        monkeypatch.setenv("DOWNLOAD_URL_TTL_SECONDS", str(ttl))
    with TestClient(create_app()) as client:
        patient_id = create_patient(client)
        note = audio_note(client, patient_id)
        put_file(aws, note["s3_key"])
        response = audio_url(client, patient_id, note["note_id"])
    assert response.status_code == 200
    body = response.json()
    assert body["expires_in_seconds"] == (ttl or 300)
    parts = urlsplit(body["url"])
    assert parts.scheme == "https" and parts.path.endswith("/" + note["s3_key"])
    query = parse_qs(parts.query)
    assert query["X-Amz-Expires"] == [str(ttl or 300)]
    assert query["X-Amz-Algorithm"] == ["AWS4-HMAC-SHA256"]


def test_audio_url_without_a_file_or_a_recording_returns_409(client, aws):
    patient_id = create_patient(client)
    pdf = pdf_note(client, patient_id)
    put_file(aws, pdf["s3_key"])
    for note_id in (
        audio_note(client, patient_id)["note_id"],
        pdf["note_id"],
        written_note(client, patient_id),
    ):
        assert audio_url(client, patient_id, note_id).status_code == 409


def test_audio_url_after_the_file_key_is_removed_returns_409(client, aws, recording):
    patient_id, note = recording
    set_attributes(aws, note, s3_key=None)
    assert audio_url(client, patient_id, note["note_id"]).status_code == 409


# --- permissions ------------------------------------------------------------------------


def test_patient_cannot_upload_complete_or_retry_a_recording(client, aws, recording):
    # The retry route and its part of this test come with retry.
    patient_id, note = recording
    me = patient(patient_id)
    assert upload(
        client, patient_id, "audio", "audio/mpeg", headers=me, appointment_id=OTHER_APPOINTMENT
    ).status_code == 403
    assert finish_upload(client, patient_id, note["note_id"], me).status_code == 403
    assert [item["status"] for item in stored_notes(aws)] == ["uploaded"]


def test_patient_cannot_approve_a_recording_summary(client, aws, draft):
    patient_id, note = draft
    response = client.post(url(patient_id, note["note_id"], "approve"), headers=patient(patient_id))
    assert response.status_code == 403
    assert stored(aws, note["note_id"])["status"] == "draft"


def test_patient_cannot_read_transcript(client, aws, draft):
    patient_id, note = draft
    put_transcript(aws, note, word(1, "ZZWORD", "0.0"))
    approve(client, patient_id, note["note_id"])
    publish(client, patient_id, note["note_id"])
    response = read_transcript(client, patient_id, note["note_id"], patient(patient_id))
    assert (response.status_code, response.json()) == (403, {"detail": "Forbidden"})


def test_patient_cannot_get_audio_url(client, draft):
    patient_id, note = draft
    approve(client, patient_id, note["note_id"])
    publish(client, patient_id, note["note_id"])
    response = audio_url(client, patient_id, note["note_id"], patient(patient_id))
    assert (response.status_code, response.json()) == (403, {"detail": "Forbidden"})


def test_other_therapist_cannot_reach_a_recording(client, aws, draft):
    patient_id, note = draft
    put_transcript(aws, note, word(1, "one", "0.0"))
    before = stored_notes(aws)
    other = therapist("dev-t2")
    note_url = url(patient_id, note["note_id"])
    calls = [
        client.get(note_url, headers=other),
        finish_upload(client, patient_id, note["note_id"], other),
        read_transcript(client, patient_id, note["note_id"], other),
        audio_url(client, patient_id, note["note_id"], other),
        client.post(f"{note_url}/approve", headers=other),
        client.put(f"{note_url}/publish", json={"published": True}, headers=other),
        upload(
            client, patient_id, "audio", "audio/mpeg", headers=other, appointment_id=OTHER_APPOINTMENT
        ),
    ]
    assert [response.status_code for response in calls] == [403] * len(calls)
    assert stored_notes(aws) == before


# --- hygiene ----------------------------------------------------------------------------


def test_logs_have_no_transcript_or_summary_text(client, aws, recording, caplog, capsys):
    patient_id, note = recording
    with caplog.at_level(logging.DEBUG):
        finish_upload(client, patient_id, note["note_id"])
        set_attributes(aws, note, status="draft", text="ZZSUMMARY", homework="ZZHOMEWORK")
        caplog.clear()  # the test's own write above is not the service's log
        put_transcript(aws, note, word(1, "ZZWORD", "0.0"))
        caplog.clear()
        assert read_transcript(client, patient_id, note["note_id"]).status_code == 200
        assert approve(client, patient_id, note["note_id"]).status_code == 200
        assert publish(client, patient_id, note["note_id"]).status_code == 200
        patient_view(client, patient_id)
    output = caplog.text + "".join(capsys.readouterr())
    for secret in ("ZZSUMMARY", "ZZHOMEWORK", "ZZWORD"):
        assert secret not in output
