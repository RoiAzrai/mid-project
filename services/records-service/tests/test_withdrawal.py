"""Consent withdrawal before the upload is confirmed: what it does at once, and what the poller
deletes afterwards. A confirmed (locked) appointment is in test_consent.py.

DynamoDB and S3 are moto; Transcribe and ai-service are the poller tests' fakes.
"""

import boto3
import pytest
from conftest import (
    APPOINTMENT,
    OTHER_APPOINTMENT,
    audio_note,
    create_patient,
    grant_both,
    patient,
    pdf_note,
    put_file,
    therapist,
    written_note,
)
from test_poller import (  # noqa: F401 (fixtures)
    ai,
    ago,
    aws_error,
    job_name,
    make_poller,
    transcribe,
    transcript_key,
)
from test_recordings import (
    SIDES,
    audio_url,
    finish_upload,
    read_transcript,
    set_attributes,
    stored,
    url,
    withdraw,
)

MARKED = ("1", True)  # processing, cleanup_pending


def recording(client, aws, patient_id: str, appointment_id: str = APPOINTMENT) -> dict:
    """An unconfirmed recording whose file is in S3."""
    note = audio_note(client, patient_id, appointment_id)
    put_file(aws, note["s3_key"])
    return note


def marked_with_files(client, aws, patient_id: str, **attributes) -> dict:
    """A processed recording already due for deletion, with its file and transcript.

    No request marks such a recording any more: these are the ones marked before consent was
    per appointment.
    """
    note = recording(client, aws, patient_id)
    put_file(aws, transcript_key(note))
    set_attributes(
        aws,
        note,
        **{
            "status": "withdrawn",
            "transcript_key": transcript_key(note),
            "processing": "1",
            "cleanup_pending": True,
            **attributes,
        },
    )
    return note


def marks(aws, note: dict) -> tuple:
    item = stored(aws, note["note_id"])
    return item.get("processing"), item.get("cleanup_pending")


def objects(aws) -> set[str]:
    return {item["Key"] for item in aws.s3.list_objects_v2(Bucket=aws.bucket).get("Contents", [])}


def expire_form(aws, note: dict) -> None:
    set_attributes(aws, note, created_at=ago(seconds=301))


def assert_cleaned(aws, note: dict) -> None:
    item = stored(aws, note["note_id"])
    assert item["files_deleted_at"]
    left = {"s3_key", "transcript_key", "processing", "cleanup_pending"}
    assert not {name for name in left if item.get(name) is not None}


# --- at once ----------------------------------------------------------------------------


@pytest.mark.parametrize("side", SIDES)
def test_withdrawal_marks_the_unconfirmed_upload_withdrawn(client, aws, side):
    patient_id = create_patient(client)
    note = recording(client, aws, patient_id)
    withdraw(client, patient_id, side)
    assert stored(aws, note["note_id"])["status"] == "withdrawn"
    assert marks(aws, note) == MARKED


@pytest.mark.parametrize("side", SIDES)
def test_withdrawal_leaves_other_appointments_notes_and_patients(client, aws, side):
    patient_id, other = create_patient(client), create_patient(client)
    grant_both(client, patient_id)
    kept = [
        written_note(client, patient_id),
        pdf_note(client, patient_id)["note_id"],
        recording(client, aws, patient_id, OTHER_APPOINTMENT)["note_id"],
        recording(client, aws, other)["note_id"],  # the same slot id, another patient
    ]
    before = [stored(aws, note_id) for note_id in kept]
    withdraw(client, patient_id, side)
    assert [stored(aws, note_id) for note_id in kept] == before
    for owner, appointment_id in ((patient_id, OTHER_APPOINTMENT), (other, APPOINTMENT)):
        consents = client.get(f"/patients/{owner}/consents", headers=therapist()).json()
        assert consents[appointment_id][side] is True


@pytest.mark.parametrize("side", SIDES)
def test_withdrawal_does_not_touch_a_written_note_linked_to_that_meeting(client, aws, side):
    patient_id = create_patient(client)
    grant_both(client, patient_id)
    linked = client.post(
        f"/patients/{patient_id}/notes",
        json={"text": "synthetic note", "appointment_id": APPOINTMENT},
        headers=therapist(),
    ).json()["note_id"]
    before = stored(aws, linked)
    withdraw(client, patient_id, side)
    assert stored(aws, linked) == before


@pytest.mark.parametrize("status", ["transcribing", "draft", "approved", "failed"])
def test_withdrawal_never_touches_a_processed_recording(client, aws, status):
    patient_id = create_patient(client)
    note = recording(client, aws, patient_id)
    # Processed, but with no lock: a recording from before consent was per appointment.
    set_attributes(aws, note, status=status, text="synthetic summary")
    before = stored(aws, note["note_id"])
    withdraw(client, patient_id, "patient")
    assert stored(aws, note["note_id"]) == before


def test_granting_consent_runs_no_withdrawal(client, aws):
    patient_id = create_patient(client)
    note = recording(client, aws, patient_id)
    grant_both(client, patient_id)
    assert stored(aws, note["note_id"])["status"] == "uploaded"
    assert marks(aws, note) == (None, None)


def test_granting_again_brings_nothing_back(client, aws):
    patient_id = create_patient(client)
    note = recording(client, aws, patient_id)
    withdraw(client, patient_id, "patient")
    grant_both(client, patient_id)
    assert stored(aws, note["note_id"])["status"] == "withdrawn"
    assert marks(aws, note) == MARKED
    assert finish_upload(client, patient_id, note["note_id"]).status_code == 409


def test_withdrawal_leaves_a_note_that_moved_meanwhile(client, aws, monkeypatch):
    patient_id = create_patient(client)
    note = recording(client, aws, patient_id)
    list_notes = client.app.state.db.list_notes

    def list_then_move(wanted_id):
        stale = list_notes(wanted_id)
        set_attributes(aws, note, status="transcribing")  # confirmed in between
        return stale

    monkeypatch.setattr(client.app.state.db, "list_notes", list_then_move)
    withdraw(client, patient_id, "therapist")
    assert stored(aws, note["note_id"])["status"] == "transcribing"
    assert marks(aws, note) == (None, None)


def test_withdrawal_retries_a_note_written_meanwhile(client, aws, monkeypatch):
    patient_id = create_patient(client)
    note = recording(client, aws, patient_id)
    mark = client.app.state.db.mark_for_cleanup
    refused = []

    def refuse_once(item):
        if not refused:
            refused.append(item)
            return False
        return mark(item)

    monkeypatch.setattr(client.app.state.db, "mark_for_cleanup", refuse_once)
    withdraw(client, patient_id, "patient")
    assert marks(aws, note) == MARKED


@pytest.mark.parametrize("side", SIDES)
def test_a_recording_marked_for_cleanup_is_not_served(client, aws, side):
    patient_id = create_patient(client)
    note = recording(client, aws, patient_id)
    withdraw(client, patient_id, side)
    # Before the poller has run: the file is still there, but it is no longer handed out.
    assert audio_url(client, patient_id, note["note_id"]).status_code == 409
    assert read_transcript(client, patient_id, note["note_id"]).status_code == 409


def test_withdrawn_recording_cannot_be_published(client, aws):
    patient_id = create_patient(client)
    note = recording(client, aws, patient_id)
    withdraw(client, patient_id, "patient")
    response = client.put(
        url(patient_id, note["note_id"], "publish"), json={"published": True}, headers=therapist()
    )
    assert response.status_code == 409


# --- the cleanup ------------------------------------------------------------------------


@pytest.mark.parametrize("side", SIDES)
def test_withdrawal_deletes_only_that_appointments_file(client, aws, make_poller, side):
    patient_id = create_patient(client)
    note = recording(client, aws, patient_id)
    other = recording(client, aws, patient_id, OTHER_APPOINTMENT)
    pdf = pdf_note(client, patient_id)
    put_file(aws, pdf["s3_key"])

    withdraw(client, patient_id, side)
    expire_form(aws, note)
    make_poller().run_once()

    assert objects(aws) == {other["s3_key"], pdf["s3_key"]}
    assert_cleaned(aws, note)


def test_cleanup_deletes_the_transcripts_of_every_attempt(client, aws, make_poller):
    patient_id = create_patient(client)
    note = marked_with_files(client, aws, patient_id, attempt=2)
    put_file(aws, transcript_key(note).replace("/1.json", "/2.json"))
    expire_form(aws, note)
    make_poller().run_once()
    assert objects(aws) == set()
    assert_cleaned(aws, note)


def test_cleanup_keeps_an_approved_summary(client, aws, make_poller):
    patient_id = create_patient(client)
    note = marked_with_files(
        client, aws, patient_id, status="approved", published=True, text="synthetic summary"
    )
    expire_form(aws, note)
    make_poller().run_once()
    assert_cleaned(aws, note)
    (seen,) = client.get(f"/patients/{patient_id}/notes", headers=patient(patient_id)).json()
    assert seen["text"] == "synthetic summary"


def test_cleanup_deletes_finished_jobs_of_every_attempt(client, aws, transcribe, make_poller):
    patient_id = create_patient(client)
    note = marked_with_files(client, aws, patient_id, attempt=2)
    second = job_name(note).removesuffix("-1") + "-2"
    transcribe.jobs = {
        job_name(note): {"TranscriptionJobStatus": "FAILED"},
        second: {"TranscriptionJobStatus": "COMPLETED"},
        "therabrief-another-1": {"TranscriptionJobStatus": "COMPLETED"},
    }
    make_poller().run_once()
    assert list(transcribe.jobs) == ["therabrief-another-1"]


def test_cleanup_deletes_a_real_job(aws, client, make_poller):
    patient_id = create_patient(client)
    note = recording(client, aws, patient_id)
    assert finish_upload(client, patient_id, note["note_id"]).status_code == 200
    # The real client against moto, so the requests are boto3's own.
    real = boto3.client("transcribe", region_name="us-east-1")
    make_poller(transcribe_client=real).run_once()
    set_attributes(aws, note, status="withdrawn", cleanup_pending=True)
    for _ in range(4):  # moto moves a job on each time it is read
        make_poller(transcribe_client=real).run_once()
    assert real.list_transcription_jobs()["TranscriptionJobSummaries"] == []


def test_running_job_is_waited_for_then_deleted_with_its_output(
    client, aws, transcribe, make_poller
):
    patient_id = create_patient(client)
    note = marked_with_files(client, aws, patient_id)
    transcribe.jobs = {job_name(note): {"TranscriptionJobStatus": "IN_PROGRESS"}}
    expire_form(aws, note)
    make_poller().run_once()
    # A running job cannot be deleted. The recording goes at once; the rest waits.
    assert note["s3_key"] not in objects(aws)
    assert job_name(note) in transcribe.jobs
    assert marks(aws, note) == MARKED
    assert stored(aws, note["note_id"]).get("files_deleted_at") is None

    transcribe.jobs[job_name(note)]["TranscriptionJobStatus"] = "COMPLETED"
    make_poller().run_once()
    assert transcribe.jobs == {}
    assert objects(aws) == set()
    assert_cleaned(aws, note)
    assert transcribe.starts == []


@pytest.mark.parametrize("side", SIDES)
def test_late_upload_after_withdrawal_is_deleted(client, aws, make_poller, side):
    patient_id = create_patient(client)
    note = audio_note(client, patient_id)
    withdraw(client, patient_id, side)
    make_poller().run_once()
    # The form is still valid, so the recording stays watched.
    assert marks(aws, note) == MARKED
    put_file(aws, note["s3_key"])
    assert finish_upload(client, patient_id, note["note_id"]).status_code == 409
    make_poller().run_once()
    assert objects(aws) == set()

    expire_form(aws, note)
    make_poller().run_once()
    assert_cleaned(aws, note)


def test_file_uploaded_just_before_the_form_expired_is_deleted(client, aws, make_poller):
    patient_id = create_patient(client)
    note = audio_note(client, patient_id)
    withdraw(client, patient_id, "patient")
    put_file(aws, note["s3_key"])
    expire_form(aws, note)
    make_poller().run_once()
    assert objects(aws) == set()
    assert_cleaned(aws, note)


def test_repeated_withdrawal_leaves_a_cleaned_recording_alone(client, aws, make_poller):
    patient_id = create_patient(client)
    note = recording(client, aws, patient_id)
    withdraw(client, patient_id, "patient")
    expire_form(aws, note)
    make_poller().run_once()
    cleaned = stored(aws, note["note_id"])
    withdraw(client, patient_id, "patient")
    withdraw(client, patient_id, "therapist")
    assert stored(aws, note["note_id"]) == cleaned


def test_cleaned_recording_marked_again_is_finished_again(client, aws, make_poller):
    patient_id = create_patient(client)
    note = recording(client, aws, patient_id)
    withdraw(client, patient_id, "patient")
    expire_form(aws, note)
    make_poller().run_once()
    set_attributes(aws, note, processing="1", cleanup_pending=True)
    make_poller().run_once()
    assert_cleaned(aws, note)


def test_failed_delete_is_tried_again(client, aws, make_poller, monkeypatch):
    patient_id = create_patient(client)
    note = recording(client, aws, patient_id)
    withdraw(client, patient_id, "patient")
    expire_form(aws, note)
    with monkeypatch.context() as patch:

        def unavailable(key):
            raise aws_error("SlowDown", 503, "DeleteObject")

        patch.setattr(client.app.state.storage, "delete", unavailable)
        make_poller().run_once()
    assert marks(aws, note) == MARKED
    assert stored(aws, note["note_id"]).get("files_deleted_at") is None
    make_poller().run_once()
    assert objects(aws) == set()
    assert_cleaned(aws, note)


def test_cleanup_needs_no_summary_call(client, aws, ai, make_poller):
    patient_id = create_patient(client)
    note = marked_with_files(client, aws, patient_id)
    expire_form(aws, note)
    make_poller().run_once()
    assert ai.requests == []
    assert objects(aws) == set()
    assert_cleaned(aws, note)
