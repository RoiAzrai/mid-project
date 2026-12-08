"""Consent withdrawal: what it does at once, and what the poller deletes afterwards.

DynamoDB and S3 are moto; Transcribe and ai-service are the poller tests' fakes.
"""

import boto3
import pytest
from conftest import (
    OTHER_APPOINTMENT,
    audio_note,
    create_patient,
    grant_both,
    patient,
    pdf_note,
    put_file,
    set_consent,
    therapist,
    upload,
    written_note,
)
from test_poller import (  # noqa: F401 (fixtures)
    SPOKEN,
    ago,
    ai,
    aws_error,
    job_name,
    make_poller,
    summarizing,
    transcribe,
    transcribing,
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


def recording_in(client, aws, patient_id: str, status: str, **attributes) -> dict:
    """A recording in `status` with its file and, as if transcribed, a transcript."""
    note = audio_note(client, patient_id)
    put_file(aws, note["s3_key"])
    put_file(aws, transcript_key(note))
    set_attributes(aws, note, status=status, transcript_key=transcript_key(note), **attributes)
    return note


def approved_in(client, aws, patient_id: str) -> dict:
    return recording_in(
        client,
        aws,
        patient_id,
        "approved",
        published=True,
        text="synthetic summary",
        homework="synthetic task",
    )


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
@pytest.mark.parametrize("status", ["uploaded", "transcribing", "summarizing", "draft", "failed"])
def test_withdrawal_marks_unapproved_audio_withdrawn_and_removes_the_draft(client, aws, side, status):
    patient_id = create_patient(client)
    note = recording_in(
        client,
        aws,
        patient_id,
        status,
        text="synthetic summary",
        homework="synthetic task",
        lease_token="held",
        lease_until=ago(seconds=-60),
    )
    withdraw(client, patient_id, side)
    item = stored(aws, note["note_id"])
    assert item["status"] == "withdrawn"
    assert not {"text", "homework", "lease_token", "lease_until"} & set(item)
    assert marks(aws, note) == MARKED


@pytest.mark.parametrize("side", SIDES)
def test_withdrawal_keeps_approved_summary(client, aws, side):
    patient_id = create_patient(client)
    note = approved_in(client, aws, patient_id)
    withdraw(client, patient_id, side)
    item = stored(aws, note["note_id"])
    assert (item["status"], item["published"]) == ("approved", True)
    assert (item["text"], item["homework"]) == ("synthetic summary", "synthetic task")
    assert marks(aws, note) == MARKED  # its files go too
    (seen,) = client.get(f"/patients/{patient_id}/notes", headers=patient(patient_id)).json()
    assert seen["text"] == "synthetic summary"


def test_withdrawal_leaves_other_notes_and_other_patients(client, aws):
    patient_id, other = create_patient(client), create_patient(client)
    grant_both(client, patient_id)
    written = written_note(client, patient_id)
    pdf = pdf_note(client, patient_id)
    others = recording_in(client, aws, other, "draft", text="synthetic summary")
    untouched = [stored(aws, note_id) for note_id in (written, pdf["note_id"], others["note_id"])]
    withdraw(client, patient_id, "patient")
    assert [stored(aws, item["note_id"]) for item in untouched] == untouched


def test_granting_consent_runs_no_withdrawal(client, aws):
    patient_id = create_patient(client)
    note = recording_in(client, aws, patient_id, "draft", text="synthetic summary")
    grant_both(client, patient_id)
    assert stored(aws, note["note_id"])["status"] == "draft"
    assert marks(aws, note) == (None, None)


def test_granting_again_brings_nothing_back(client, aws):
    patient_id = create_patient(client)
    note = recording_in(client, aws, patient_id, "draft", text="synthetic summary")
    withdraw(client, patient_id, "patient")
    grant_both(client, patient_id)
    item = stored(aws, note["note_id"])
    assert item["status"] == "withdrawn" and "text" not in item
    assert marks(aws, note) == MARKED


def test_withdrawal_catches_a_recording_that_failed_meanwhile(client, aws, monkeypatch):
    patient_id = create_patient(client)
    note = recording_in(client, aws, patient_id, "transcribing")
    list_notes = client.app.state.db.list_notes

    def list_then_fail(wanted_id):
        stale = list_notes(wanted_id)
        set_attributes(aws, note, status="failed")  # the poller gave up in between
        return stale

    monkeypatch.setattr(client.app.state.db, "list_notes", list_then_fail)
    withdraw(client, patient_id, "therapist")
    assert stored(aws, note["note_id"])["status"] == "withdrawn"
    assert marks(aws, note) == MARKED


@pytest.mark.parametrize("side", SIDES)
def test_a_recording_marked_for_cleanup_is_not_served(client, aws, side):
    patient_id = create_patient(client)
    note = approved_in(client, aws, patient_id)
    withdraw(client, patient_id, side)
    # Before the poller has run: the files are still there, but they are no longer handed out.
    assert audio_url(client, patient_id, note["note_id"]).status_code == 409
    assert read_transcript(client, patient_id, note["note_id"]).status_code == 409


def test_withdrawn_recording_cannot_be_published(client, aws):
    patient_id = create_patient(client)
    note = recording_in(client, aws, patient_id, "draft", text="synthetic summary")
    withdraw(client, patient_id, "patient")
    response = client.put(
        url(patient_id, note["note_id"], "publish"), json={"published": True}, headers=therapist()
    )
    assert response.status_code == 409


# --- the cleanup ------------------------------------------------------------------------


@pytest.mark.parametrize("side", SIDES)
def test_withdrawal_deletes_recording_and_transcript(client, aws, make_poller, side):
    patient_id = create_patient(client)
    approved = approved_in(client, aws, patient_id)
    response = upload(client, patient_id, "audio", "audio/mpeg", appointment_id=OTHER_APPOINTMENT)
    retried = response.json()["note"]
    set_attributes(aws, retried, status="failed", attempt=2)
    put_file(aws, retried["s3_key"])
    put_file(aws, transcript_key(retried))  # attempt 1
    put_file(aws, transcript_key(retried).replace("/1.json", "/2.json"))
    pdf = pdf_note(client, patient_id)
    put_file(aws, pdf["s3_key"])

    withdraw(client, patient_id, side)
    for note in (approved, retried):
        expire_form(aws, note)
    make_poller().run_once()

    assert objects(aws) == {pdf["s3_key"]}
    for note in (approved, retried):
        assert_cleaned(aws, note)
    assert stored(aws, approved["note_id"])["text"] == "synthetic summary"


def test_cleanup_deletes_finished_jobs_of_every_attempt(client, aws, transcribe, make_poller):
    patient_id = create_patient(client)
    note = approved_in(client, aws, patient_id)
    set_attributes(aws, note, attempt=2)
    second = job_name(note).removesuffix("-1") + "-2"
    transcribe.jobs = {
        job_name(note): {"TranscriptionJobStatus": "FAILED"},
        second: {"TranscriptionJobStatus": "COMPLETED"},
        "therabrief-another-1": {"TranscriptionJobStatus": "COMPLETED"},
    }
    withdraw(client, patient_id, "patient")
    make_poller().run_once()
    assert list(transcribe.jobs) == ["therabrief-another-1"]


def test_cleanup_deletes_a_real_job(aws, client, transcribing, make_poller):
    patient_id, note = transcribing
    # The real client against moto, so the requests are boto3's own.
    real = boto3.client("transcribe", region_name="us-east-1")
    make_poller(transcribe_client=real).run_once()
    withdraw(client, patient_id, "patient")
    for _ in range(4):  # moto moves a job on each time it is read
        make_poller(transcribe_client=real).run_once()
    assert real.list_transcription_jobs()["TranscriptionJobSummaries"] == []


def test_running_job_is_waited_for_then_deleted_with_its_output(
    client, aws, transcribing, transcribe, make_poller
):
    patient_id, note = transcribing
    make_poller().run_once()
    withdraw(client, patient_id, "patient")
    expire_form(aws, note)
    make_poller().run_once()
    # A running job cannot be deleted. The recording goes at once; the rest waits.
    assert note["s3_key"] not in objects(aws)
    assert job_name(note) in transcribe.jobs
    assert marks(aws, note) == MARKED
    assert stored(aws, note["note_id"]).get("files_deleted_at") is None

    transcribe.complete(*SPOKEN)
    make_poller().run_once()
    assert transcribe.jobs == {}
    assert objects(aws) == set()
    assert_cleaned(aws, note)
    assert stored(aws, note["note_id"])["status"] == "withdrawn"
    assert len(transcribe.starts) == 1  # never started again


def test_late_upload_after_withdrawal_is_deleted(client, aws, make_poller):
    patient_id = create_patient(client)
    note = audio_note(client, patient_id)
    withdraw(client, patient_id, "patient")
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
    note = approved_in(client, aws, patient_id)
    withdraw(client, patient_id, "patient")
    expire_form(aws, note)
    make_poller().run_once()
    cleaned = stored(aws, note["note_id"])
    withdraw(client, patient_id, "patient")
    withdraw(client, patient_id, "therapist")
    assert stored(aws, note["note_id"]) == cleaned


def test_cleaned_recording_marked_again_is_finished_again(client, aws, make_poller):
    patient_id = create_patient(client)
    note = approved_in(client, aws, patient_id)
    withdraw(client, patient_id, "patient")
    expire_form(aws, note)
    make_poller().run_once()
    # A second withdrawal that read the note before the cleanup finished.
    set_attributes(aws, note, processing="1", cleanup_pending=True)
    make_poller().run_once()
    assert_cleaned(aws, note)


def test_failed_delete_is_tried_again(client, aws, make_poller, monkeypatch):
    patient_id = create_patient(client)
    note = approved_in(client, aws, patient_id)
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


def test_cleanup_needs_no_summary_call(client, aws, summarizing, ai, make_poller):
    patient_id, note = summarizing
    withdraw(client, patient_id, "therapist")
    expire_form(aws, note)
    make_poller().run_once()
    assert ai.requests == []
    assert objects(aws) == set()
    assert_cleaned(aws, note)
