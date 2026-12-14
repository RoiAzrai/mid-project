"""Editing a written note: text and homework only, what it refuses, and what it clears.

A recording or a PDF is never edited. An edit keeps the status and the published flag.
DynamoDB is moto; the brief is saved through the brief route, as ai-service does.
"""

import pytest
from conftest import (
    NOTE_APPOINTMENT,
    audio_note,
    create_patient,
    patient,
    pdf_note,
    publish,
    put_file,
    therapist,
    written_note,
)
from test_note_delete import brief_citing, delete
from test_recordings import set_attributes, stored

from notes import MAX_TEXT_LENGTH


def url(patient_id: str, note_id: str) -> str:
    return f"/patients/{patient_id}/notes/{note_id}"


def edit(client, patient_id: str, note_id: str, body: dict, headers: dict | None = None):
    return client.patch(url(patient_id, note_id), json=body, headers=headers or therapist())


def save_brief(client, patient_id: str, note_id: str) -> None:
    response = client.put(
        f"/patients/{patient_id}/brief", json=brief_citing(note_id), headers=therapist()
    )
    assert response.status_code == 200, response.text


def brief_status(client, patient_id: str) -> int:
    return client.get(f"/patients/{patient_id}/brief", headers=therapist()).status_code


# --- the edit itself --------------------------------------------------------------------


@pytest.mark.parametrize("link", ["2026-12-08T07:00:00Z", None])
def test_patch_cannot_change_or_remove_the_meeting_link(client, aws, link):
    patient_id = create_patient(client)
    note_id = written_note(client, patient_id)

    refused = edit(client, patient_id, note_id, {"text": "synthetic edit", "appointment_id": link})
    kept = edit(client, patient_id, note_id, {"text": "synthetic edit"})

    assert refused.status_code == 422
    assert (kept.status_code, kept.json()["appointment_id"]) == (200, NOTE_APPOINTMENT)
    assert stored(aws, note_id)["appointment_id"] == NOTE_APPOINTMENT


def test_owner_edits_text_and_homework_and_the_note_stays_approved(client, aws):
    patient_id = create_patient(client)
    note_id = written_note(client, patient_id, "synthetic first text")
    before = stored(aws, note_id)

    response = edit(
        client, patient_id, note_id, {"text": "synthetic second text", "homework": "task one"}
    )

    assert response.status_code == 200, response.text
    body = response.json()
    assert body["text"] == "synthetic second text"
    assert body["homework"] == "task one"
    assert body["status"] == "approved"
    assert body["published"] is False
    assert body["created_at"] == before["created_at"]
    assert body["edited_at"] is not None
    assert body["updated_at"] > before["updated_at"]
    assert stored(aws, note_id)["text"] == "synthetic second text"


def test_edit_keeps_the_published_flag(client, aws):
    patient_id = create_patient(client)
    note_id = written_note(client, patient_id, "synthetic first text")
    assert publish(client, patient_id, note_id).status_code == 200

    assert edit(client, patient_id, note_id, {"text": "synthetic second"}).status_code == 200

    (seen,) = client.get(f"/patients/{patient_id}/notes", headers=patient(patient_id)).json()
    assert seen["text"] == "synthetic second"
    assert seen["homework"] is None


def test_edit_without_homework_clears_it(client, aws):
    patient_id = create_patient(client)
    note_id = written_note(client, patient_id)
    assert edit(client, patient_id, note_id, {"text": "a", "homework": "b"}).status_code == 200
    assert edit(client, patient_id, note_id, {"text": "c"}).json()["homework"] is None


def test_edit_records_the_time_in_the_table(client, aws):
    patient_id = create_patient(client)
    note_id = written_note(client, patient_id, "synthetic first text")
    assert edit(client, patient_id, note_id, {"text": "synthetic second"}).status_code == 200
    assert stored(aws, note_id)["edited_at"]


# --- validation: the same as create -------------------------------------------------------


@pytest.mark.parametrize(
    "body",
    [
        {},
        {"text": ""},
        {"text": "x" * (MAX_TEXT_LENGTH + 1)},
        {"text": "ok", "homework": "x" * (MAX_TEXT_LENGTH + 1)},
        {"text": "ok", "published": True},
        {"text": "ok", "status": "draft"},
    ],
)
def test_invalid_edit_is_422_and_changes_nothing(client, aws, body):
    patient_id = create_patient(client)
    note_id = written_note(client, patient_id, "synthetic first text")
    before = stored(aws, note_id)
    assert edit(client, patient_id, note_id, body).status_code == 422
    assert stored(aws, note_id) == before


# --- what is refused ----------------------------------------------------------------------


def test_edit_of_a_pdf_is_409(client, aws):
    patient_id = create_patient(client)
    note = pdf_note(client, patient_id)
    put_file(aws, note["s3_key"])
    before = stored(aws, note["note_id"])
    assert edit(client, patient_id, note["note_id"], {"text": "x"}).status_code == 409
    assert stored(aws, note["note_id"]) == before


@pytest.mark.parametrize("status", ["draft", "approved"])
def test_edit_of_a_recording_is_409(client, aws, status):
    patient_id = create_patient(client)
    note = audio_note(client, patient_id)
    set_attributes(aws, note, status=status, text="synthetic summary")
    before = stored(aws, note["note_id"])
    assert edit(client, patient_id, note["note_id"], {"text": "x"}).status_code == 409
    assert stored(aws, note["note_id"]) == before


def test_edit_of_an_unknown_note_is_404(client):
    patient_id = create_patient(client)
    response = edit(client, patient_id, "20261201T070000000000Z-0123456789abcdef", {"text": "x"})
    assert response.status_code == 404


def test_edit_of_a_malformed_note_id_is_404(client):
    patient_id = create_patient(client)
    assert edit(client, patient_id, "not-a-note", {"text": "x"}).status_code == 404


def test_edit_of_another_patients_note_is_404(client, aws):
    first = create_patient(client)
    second = create_patient(client)
    note_id = written_note(client, first, "synthetic first text")
    assert edit(client, second, note_id, {"text": "x"}).status_code == 404
    assert stored(aws, note_id)["text"] == "synthetic first text"


def test_edit_of_a_deleted_note_is_404(client, aws):
    patient_id = create_patient(client)
    note_id = written_note(client, patient_id)
    assert delete(client, patient_id, note_id).status_code == 200
    assert edit(client, patient_id, note_id, {"text": "x"}).status_code == 404


def test_edit_without_a_token_is_401(client, aws):
    patient_id = create_patient(client)
    note_id = written_note(client, patient_id, "synthetic first text")
    response = client.patch(url(patient_id, note_id), json={"text": "x"})
    assert response.status_code == 401
    assert stored(aws, note_id)["text"] == "synthetic first text"


def test_patient_cannot_edit_a_note(client, aws):
    patient_id = create_patient(client)
    note_id = written_note(client, patient_id, "synthetic first text")
    response = edit(client, patient_id, note_id, {"text": "x"}, headers=patient(patient_id))
    assert response.status_code == 403
    assert stored(aws, note_id)["text"] == "synthetic first text"


def test_other_therapist_cannot_edit_a_note(client, aws):
    patient_id = create_patient(client, therapist_id="dev-t1")
    note_id = written_note(client, patient_id, "synthetic first text")
    response = edit(client, patient_id, note_id, {"text": "x"}, headers=therapist("dev-t2"))
    assert response.status_code == 403
    assert stored(aws, note_id)["text"] == "synthetic first text"


def test_edit_that_loses_a_race_is_409(client, aws, monkeypatch):
    patient_id = create_patient(client)
    note_id = written_note(client, patient_id, "synthetic first text")
    monkeypatch.setattr(client.app.state.db, "edit_written_note", lambda *args, **kwargs: None)
    assert edit(client, patient_id, note_id, {"text": "x"}).status_code == 409
    assert stored(aws, note_id)["text"] == "synthetic first text"


# --- the saved brief ----------------------------------------------------------------------


def test_editing_a_note_clears_a_brief_that_cites_it(client, aws):
    patient_id = create_patient(client)
    cited = written_note(client, patient_id, "synthetic first text")
    save_brief(client, patient_id, cited)

    assert edit(client, patient_id, cited, {"text": "synthetic second"}).status_code == 200
    assert brief_status(client, patient_id) == 404


def test_editing_a_note_keeps_a_brief_that_does_not_cite_it(client, aws):
    patient_id = create_patient(client)
    cited = written_note(client, patient_id, "synthetic cited")
    edited = written_note(client, patient_id, "synthetic first text")
    save_brief(client, patient_id, cited)

    assert edit(client, patient_id, edited, {"text": "synthetic second"}).status_code == 200
    assert brief_status(client, patient_id) == 200


def test_refused_edit_keeps_the_brief(client, aws):
    patient_id = create_patient(client)
    note = audio_note(client, patient_id)
    set_attributes(aws, note, status="draft", text="synthetic summary")
    save_brief(client, patient_id, note["note_id"])

    assert edit(client, patient_id, note["note_id"], {"text": "x"}).status_code == 409
    assert brief_status(client, patient_id) == 200

