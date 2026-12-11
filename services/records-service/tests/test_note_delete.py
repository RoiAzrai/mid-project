"""Deleting a note: who may, what it does at once, and what the poller removes afterwards.

A deleted note leaves every list at once and keeps its files until the poller has deleted them.
DynamoDB and S3 are moto; Transcribe and ai-service are the poller tests' fakes.
"""

import pytest
from conftest import (
    APPOINTMENT,
    approve,
    audio_note,
    create_patient,
    patient,
    pdf_note,
    publish,
    put_file,
    stored_notes,
    therapist,
    upload,
    written_note,
)
from test_poller import (  # noqa: F401 (fixtures)
    ago,
    aws_error,
    ai,
    job_name,
    make_poller,
    transcribe,
    transcript_key,
)
from test_recordings import finish_upload, set_attributes, stored, withdraw

IN_FLIGHT = ["uploaded", "transcribing", "summarizing"]
DELETABLE_RECORDING = ["draft", "approved", "failed", "withdrawn"]


def url(patient_id: str, note_id: str) -> str:
    return f"/patients/{patient_id}/notes/{note_id}"


def brief_citing(note_id: str) -> dict:
    """A valid saved brief whose one sentence cites this note. Shared with the edit tests."""
    return {
        "status": "ok",
        "generated_at": "2026-12-01T07:00:00Z",
        "prompt_version": "brief-v1",
        "record_sentences": [
            {
                "text": "synthetic sentence",
                "sources": [{"note_id": note_id, "note_date": "2026-12-01"}],
            }
        ],
        "suggestions": [],
    }


def delete(client, patient_id: str, note_id: str, headers: dict | None = None):
    return client.delete(url(patient_id, note_id), headers=headers or therapist())


def objects(aws) -> set[str]:
    return {item["Key"] for item in aws.s3.list_objects_v2(Bucket=aws.bucket).get("Contents", [])}


def in_table(aws, note_id: str) -> bool:
    return any(item["note_id"] == note_id for item in stored_notes(aws))


def expire_form(aws, note: dict) -> None:
    set_attributes(aws, note, created_at=ago(seconds=301))


def approved_recording(client, aws) -> tuple[str, dict]:
    """A patient with an approved summary of one recording, its file and its transcript in S3.

    The upload is confirmed the real way, so the appointment is locked as it is in production.
    """
    patient_id = create_patient(client)
    note = audio_note(client, patient_id)
    put_file(aws, note["s3_key"])
    assert finish_upload(client, patient_id, note["note_id"]).status_code == 200
    put_file(aws, transcript_key(note))
    item = stored(aws, note["note_id"])
    item.pop("processing", None)  # the poller has no work on an approved summary
    aws.notes.put_item(
        Item={
            **item,
            "status": "approved",
            "text": "synthetic summary",
            "transcript_key": transcript_key(note),
        }
    )
    return patient_id, note


def approved_pdf(client, aws) -> tuple[str, dict]:
    patient_id = create_patient(client)
    note = pdf_note(client, patient_id)
    put_file(aws, note["s3_key"])
    assert approve(client, patient_id, note["note_id"]).status_code == 200
    return patient_id, note


# --- who may delete, and what is refused -------------------------------------------------


def test_owner_deletes_a_written_note(client, aws):
    patient_id = create_patient(client)
    note_id = written_note(client, patient_id)
    response = delete(client, patient_id, note_id)
    assert response.status_code == 200
    assert response.json() == {"note_id": note_id, "deleted": True}
    assert not in_table(aws, note_id)  # no files: the row goes at once


def test_deleted_note_is_not_found_again(client, aws):
    patient_id = create_patient(client)
    note_id = written_note(client, patient_id)
    assert delete(client, patient_id, note_id).status_code == 200
    assert client.get(url(patient_id, note_id), headers=therapist()).status_code == 404
    assert delete(client, patient_id, note_id).status_code == 404


def test_deleted_note_leaves_the_therapist_and_patient_lists_at_once(client, aws):
    patient_id = create_patient(client)
    kept = written_note(client, patient_id, "synthetic kept note")
    gone = written_note(client, patient_id, "synthetic gone note")
    publish(client, patient_id, gone)
    publish(client, patient_id, kept)

    assert delete(client, patient_id, gone).status_code == 200

    therapist_list = client.get(f"/patients/{patient_id}/notes", headers=therapist()).json()
    patient_list = client.get(f"/patients/{patient_id}/notes", headers=patient(patient_id)).json()
    assert [note["note_id"] for note in therapist_list] == [kept]
    assert [note["note_id"] for note in patient_list] == [kept]


def test_unknown_note_is_404(client):
    patient_id = create_patient(client)
    assert delete(client, patient_id, "20261201T070000000000Z-0123456789abcdef").status_code == 404


def test_malformed_note_id_is_404(client):
    patient_id = create_patient(client)
    assert delete(client, patient_id, "not-a-note").status_code == 404


def test_other_patients_note_is_404(client, aws):
    first = create_patient(client)
    second = create_patient(client)
    note_id = written_note(client, first)
    assert delete(client, second, note_id).status_code == 404
    assert in_table(aws, note_id)


def test_delete_without_a_token_is_401(client, aws):
    patient_id = create_patient(client)
    note_id = written_note(client, patient_id)
    assert client.delete(url(patient_id, note_id)).status_code == 401
    assert in_table(aws, note_id)


def test_patient_cannot_delete_a_note(client, aws):
    patient_id = create_patient(client)
    note_id = written_note(client, patient_id)
    assert delete(client, patient_id, note_id, patient(patient_id)).status_code == 403
    assert in_table(aws, note_id)


def test_other_therapist_cannot_delete_a_note(client, aws):
    patient_id = create_patient(client, therapist_id="dev-t1")
    note_id = written_note(client, patient_id)
    assert delete(client, patient_id, note_id, therapist("dev-t2")).status_code == 403
    assert in_table(aws, note_id)


@pytest.mark.parametrize("status", IN_FLIGHT)
def test_recording_in_progress_cannot_be_deleted(client, aws, status):
    patient_id = create_patient(client)
    note = audio_note(client, patient_id)
    set_attributes(aws, note, status=status)
    assert delete(client, patient_id, note["note_id"]).status_code == 409
    item = stored(aws, note["note_id"])
    assert item["status"] == status
    assert item.get("deleted_at") is None


@pytest.mark.parametrize("status", DELETABLE_RECORDING)
def test_recording_that_is_ready_or_finished_can_be_deleted(client, aws, status):
    patient_id = create_patient(client)
    note = audio_note(client, patient_id)
    set_attributes(aws, note, status=status)
    assert delete(client, patient_id, note["note_id"]).status_code == 200
    assert client.get(url(patient_id, note["note_id"]), headers=therapist()).status_code == 404


def test_a_race_that_loses_to_a_new_status_is_409(client, aws, monkeypatch):
    patient_id, note = approved_recording(client, aws)
    monkeypatch.setattr(client.app.state.db, "mark_deleted", lambda note: False)
    assert delete(client, patient_id, note["note_id"]).status_code == 409
    assert stored(aws, note["note_id"]).get("deleted_at") is None


# --- what happens at once, and what the poller removes afterwards -------------------------


def test_deleted_recording_is_hidden_but_its_files_stay_until_the_poller_runs(client, aws):
    patient_id, note = approved_recording(client, aws)
    assert delete(client, patient_id, note["note_id"]).status_code == 200
    item = stored(aws, note["note_id"])
    assert item["deleted_at"] and item["processing"] == "1" and item["cleanup_pending"] is True
    assert objects(aws) == {note["s3_key"], transcript_key(note)}
    listed = client.get(f"/patients/{patient_id}/notes", headers=therapist()).json()
    assert listed == []


def test_poller_removes_a_deleted_recording_its_transcript_and_its_row(
    client, aws, make_poller
):
    patient_id, note = approved_recording(client, aws)
    assert delete(client, patient_id, note["note_id"]).status_code == 200
    expire_form(aws, note)
    make_poller().run_once()
    assert objects(aws) == set()
    assert not in_table(aws, note["note_id"])


def test_poller_removes_a_deleted_pdf_file_and_its_row(client, aws, make_poller):
    patient_id, note = approved_pdf(client, aws)
    assert delete(client, patient_id, note["note_id"]).status_code == 200
    expire_form(aws, note)
    make_poller().run_once()
    assert objects(aws) == set()
    assert not in_table(aws, note["note_id"])


def test_deleted_recording_waits_for_its_running_job(client, aws, transcribe, make_poller):
    patient_id, note = approved_recording(client, aws)
    transcribe.jobs = {job_name(note): {"TranscriptionJobStatus": "IN_PROGRESS"}}
    assert delete(client, patient_id, note["note_id"]).status_code == 200
    expire_form(aws, note)
    make_poller().run_once()
    assert in_table(aws, note["note_id"])  # the job cannot be deleted yet

    transcribe.jobs[job_name(note)]["TranscriptionJobStatus"] = "COMPLETED"
    make_poller().run_once()
    assert transcribe.jobs == {}
    assert not in_table(aws, note["note_id"])


def test_note_deleted_during_its_own_cleanup_is_removed_on_the_next_pass(
    client, aws, make_poller, monkeypatch
):
    """A consent withdrawal's cleanup, and a delete that lands before the poller finishes it."""
    patient_id = create_patient(client)
    note = audio_note(client, patient_id)
    put_file(aws, note["s3_key"])
    withdraw(client, patient_id, "patient")
    expire_form(aws, note)
    db = client.app.state.db
    real_update = db.update_recording

    def deleted_just_before_the_finish(note_read, changes, **kwargs):
        if "files_deleted_at" in changes:
            assert db.mark_deleted(note_read)
        return real_update(note_read, changes, **kwargs)

    monkeypatch.setattr(db, "update_recording", deleted_just_before_the_finish)
    make_poller().run_once()
    assert in_table(aws, note["note_id"])  # refused: the finish saw the delete mark

    monkeypatch.setattr(db, "update_recording", real_update)
    make_poller().run_once()
    assert not in_table(aws, note["note_id"])
    assert objects(aws) == set()


def test_brief_saved_again_during_a_delete_is_checked_again(client, aws, monkeypatch):
    patient_id = create_patient(client)
    note_id = written_note(client, patient_id)
    save = client.put(
        f"/patients/{patient_id}/brief", json=brief_citing(note_id), headers=therapist()
    )
    assert save.status_code == 200, save.text
    db = client.app.state.db
    real_remove = db.remove_brief
    removals = []

    def saved_again_first(therapist_id, patient, brief):
        removals.append(brief)
        if len(removals) == 1:
            # Another save lands between the read and the removal: the stale copy is refused.
            db.set_brief(therapist_id, patient, {**brief, "generated_at": "2026-12-02T07:00:00Z"})
            return False
        return real_remove(therapist_id, patient, brief)

    monkeypatch.setattr(db, "remove_brief", saved_again_first)
    assert delete(client, patient_id, note_id).status_code == 200
    assert len(removals) == 2
    assert client.get(f"/patients/{patient_id}/brief", headers=therapist()).status_code == 404


def test_failed_s3_delete_is_tried_again_until_nothing_is_left(
    client, aws, make_poller, monkeypatch
):
    patient_id, note = approved_recording(client, aws)
    assert delete(client, patient_id, note["note_id"]).status_code == 200
    expire_form(aws, note)
    storage = client.app.state.storage
    real_delete = storage.delete

    def transcript_unavailable(key):
        if key.startswith("transcripts/"):
            raise aws_error("SlowDown", 503, "DeleteObject")
        real_delete(key)

    with monkeypatch.context() as patch:
        patch.setattr(storage, "delete", transcript_unavailable)
        make_poller().run_once()
    # The audio went; the transcript and the row wait for the next pass.
    assert objects(aws) == {transcript_key(note)}
    assert in_table(aws, note["note_id"])
    assert client.get(f"/patients/{patient_id}/notes", headers=therapist()).json() == []

    make_poller().run_once()
    assert objects(aws) == set()
    assert not in_table(aws, note["note_id"])


def test_deleted_recording_frees_its_appointment_for_a_new_upload(client, aws):
    patient_id, note = approved_recording(client, aws)
    assert delete(client, patient_id, note["note_id"]).status_code == 200
    response = upload(client, patient_id, "audio", "audio/mpeg", appointment_id=APPOINTMENT)
    assert response.status_code == 201, response.text


def test_deleting_a_recording_keeps_the_appointment_locked(client, aws):
    patient_id, note = approved_recording(client, aws)
    assert delete(client, patient_id, note["note_id"]).status_code == 200
    withdraw(client, patient_id, "patient", status=409)


# --- the saved brief ----------------------------------------------------------------------


def test_deleting_a_note_clears_a_brief_that_cites_it(client, aws):
    patient_id = create_patient(client)
    cited = written_note(client, patient_id)
    other = written_note(client, patient_id)
    save = client.put(
        f"/patients/{patient_id}/brief", json=brief_citing(cited), headers=therapist()
    )
    assert save.status_code == 200, save.text

    assert delete(client, patient_id, cited).status_code == 200
    assert client.get(f"/patients/{patient_id}/brief", headers=therapist()).status_code == 404
    assert in_table(aws, other)


def test_deleting_a_note_keeps_a_brief_that_does_not_cite_it(client, aws):
    patient_id = create_patient(client)
    cited = written_note(client, patient_id)
    gone = written_note(client, patient_id)
    save = client.put(
        f"/patients/{patient_id}/brief", json=brief_citing(cited), headers=therapist()
    )
    assert save.status_code == 200, save.text

    assert delete(client, patient_id, gone).status_code == 200
    kept = client.get(f"/patients/{patient_id}/brief", headers=therapist())
    assert kept.status_code == 200
    assert kept.json()["record_sentences"][0]["sources"][0]["note_id"] == cited
