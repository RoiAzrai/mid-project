"""The poller: Transcribe jobs, summaries and the status changes it makes.

Transcribe and ai-service are fakes; DynamoDB and S3 are moto. A "restart" is a new Poller.
"""

import json
import logging
import threading
from datetime import UTC, datetime, timedelta

import boto3
import httpx
import pytest
from botocore.exceptions import ClientError, EndpointConnectionError
from conftest import approve, audio_note, create_patient, grant_both, put_file, therapist
from pydantic import SecretStr
from test_recordings import (
    SIDES,
    finish_upload,
    mark,
    set_attributes,
    stored,
    transcribe_output,
    withdraw,
    word,
)

import config
from poller import Poller, run_forever
from summaries import SummaryClient

SECRET = "test-only-service-secret-0123456789"
SPOKEN = (word(1, "ZZWORD", "0.0"), mark(1, "."), word(2, "reply", "2.5"))
GOOD = {"summary": "ZZSUMMARY", "homework": ["ZZHOMEWORK one", "task two"]}


def ago(**delta) -> str:
    return (datetime.now(UTC) - timedelta(**delta)).isoformat(timespec="microseconds")


def aws_error(code: str, status: int, operation: str = "StartTranscriptionJob") -> ClientError:
    return ClientError(
        {"Error": {"Code": code, "Message": "fake"}, "ResponseMetadata": {"HTTPStatusCode": status}},
        operation,
    )


class FakeTranscribe:
    """Jobs by name. A test finishes a job with complete() or by setting its status."""

    def __init__(self, aws):
        self.aws = aws
        self.jobs: dict[str, dict] = {}
        self.starts: list[dict] = []
        self.start_error: Exception | None = None
        self.get_error: Exception | None = None

    def get_transcription_job(self, TranscriptionJobName):
        if self.get_error:
            raise self.get_error
        if TranscriptionJobName not in self.jobs:
            raise aws_error("BadRequestException", 400, "GetTranscriptionJob")
        return {"TranscriptionJob": dict(self.jobs[TranscriptionJobName])}

    def start_transcription_job(self, **request):
        self.starts.append(request)
        if self.start_error:
            raise self.start_error
        name = request["TranscriptionJobName"]
        if name in self.jobs:
            raise aws_error("ConflictException", 409)
        self.jobs[name] = {"TranscriptionJobStatus": "IN_PROGRESS", "request": request}
        return {"TranscriptionJob": dict(self.jobs[name])}

    def delete_transcription_job(self, TranscriptionJobName):
        job = self.jobs.get(TranscriptionJobName)
        # As AWS: a job that is not there, or still running, cannot be deleted.
        if job is None or job["TranscriptionJobStatus"] in ("QUEUED", "IN_PROGRESS"):
            raise aws_error("BadRequestException", 400, "DeleteTranscriptionJob")
        del self.jobs[TranscriptionJobName]

    def complete(self, *items: dict, body: bytes | None = None) -> None:
        """The only job finishes and writes its output, as Transcribe does."""
        (job,) = self.jobs.values()
        job["TranscriptionJobStatus"] = "COMPLETED"
        self.aws.s3.put_object(
            Bucket=job["request"]["OutputBucketName"],
            Key=job["request"]["OutputKey"],
            Body=body or json.dumps(transcribe_output(*items)).encode(),
        )


class FakeAi:
    """ai-service. Answers are used in order, the last one repeats.

    An answer is (status, body), an exception to raise, or a function to run first that returns one.
    """

    def __init__(self):
        self.answers: list = [(200, GOOD)]
        self.requests: list[httpx.Request] = []

    def __call__(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        answer = self.answers.pop(0) if len(self.answers) > 1 else self.answers[0]
        if callable(answer):
            answer = answer()
        if isinstance(answer, Exception):
            raise answer
        status, body = answer
        if isinstance(body, bytes):
            return httpx.Response(status, content=body)
        return httpx.Response(status, json=body)


@pytest.fixture
def transcribe(aws) -> FakeTranscribe:
    return FakeTranscribe(aws)


@pytest.fixture
def ai() -> FakeAi:
    return FakeAi()


@pytest.fixture
def make_poller(client, transcribe, ai):
    def make(transcribe_client=None, **settings_changes) -> Poller:
        settings = config.get_settings().model_copy(
            update={"summary_service_secret": SecretStr(SECRET), **settings_changes}
        )
        return Poller(
            settings,
            client.app.state.db,
            client.app.state.storage,
            transcribe_client or transcribe,
            SummaryClient(settings, transport=httpx.MockTransport(ai)),
        )

    return make


@pytest.fixture
def transcribing(client, aws) -> tuple[str, dict]:
    """A recording whose upload is finished."""
    patient_id = create_patient(client)
    note = audio_note(client, patient_id)
    put_file(aws, note["s3_key"])
    assert finish_upload(client, patient_id, note["note_id"]).status_code == 200
    return patient_id, note


@pytest.fixture
def summarizing(aws, transcribing, transcribe, make_poller) -> tuple[str, dict]:
    patient_id, note = transcribing
    poller = make_poller()
    poller.run_once()
    transcribe.complete(*SPOKEN)
    poller.run_once()
    assert stored(aws, note["note_id"])["status"] == "summarizing"
    return patient_id, note


def transcript_key(note: dict) -> str:
    return f"transcripts/{note['patient_id']}/{note['note_id']}/1.json"


def job_name(note: dict) -> str:
    return f"therabrief-{note['note_id']}-1"


def assert_failed(aws, note: dict, stage: str, error_code: str) -> None:
    item = stored(aws, note["note_id"])
    assert (item["status"], item["failed_stage"], item["error_code"]) == ("failed", stage, error_code)
    assert not {"processing", "lease_token", "lease_until"} & set(item)
    assert item["text"] is None


# --- the Transcribe job -----------------------------------------------------------------


def test_poller_starts_the_job_for_a_finished_upload(aws, transcribing, transcribe, make_poller):
    _, note = transcribing
    make_poller().run_once()
    assert transcribe.starts == [
        {
            "TranscriptionJobName": job_name(note),
            "LanguageCode": "he-IL",
            "Media": {"MediaFileUri": f"s3://{aws.bucket}/{note['s3_key']}"},
            "MediaFormat": "mp3",
            "OutputBucketName": aws.bucket,
            "OutputKey": transcript_key(note),
            "Settings": {"ShowSpeakerLabels": True, "MaxSpeakerLabels": 2},
        }
    ]
    assert stored(aws, note["note_id"])["status"] == "transcribing"


def test_restarted_poller_does_not_start_a_second_job(aws, transcribing, make_poller):
    _, note = transcribing
    # The real client against moto, so the request and the "not found" answer are boto3's own.
    real = boto3.client("transcribe", region_name="us-east-1")
    make_poller(transcribe_client=real).run_once()
    make_poller(transcribe_client=real).run_once()
    jobs = real.list_transcription_jobs()["TranscriptionJobSummaries"]
    assert [job["TranscriptionJobName"] for job in jobs] == [job_name(note)]


def test_job_started_by_another_pass_is_not_an_error(aws, transcribing, transcribe, make_poller):
    _, note = transcribing
    make_poller().run_once()
    real_get = transcribe.get_transcription_job
    answers = [aws_error("BadRequestException", 400, "GetTranscriptionJob")]

    def not_there_yet(**kwargs):
        if answers:
            raise answers.pop()
        return real_get(**kwargs)

    transcribe.get_transcription_job = not_there_yet
    make_poller().run_once()
    assert len(transcribe.jobs) == 1
    assert stored(aws, note["note_id"])["status"] == "transcribing"


def test_completed_job_moves_to_summarizing(aws, summarizing):
    _, note = summarizing
    item = stored(aws, note["note_id"])
    assert item["transcript_key"] == transcript_key(note)
    assert (item["processing"], item["summary_tries"]) == ("1", 0)


def test_failed_job_fails_the_recording(aws, transcribing, transcribe, make_poller):
    _, note = transcribing
    make_poller().run_once()
    transcribe.jobs[job_name(note)]["TranscriptionJobStatus"] = "FAILED"
    make_poller().run_once()
    assert_failed(aws, note, "transcription", "transcribe_failed")


def test_job_that_cannot_be_started_fails_at_once(aws, transcribing, transcribe, make_poller):
    _, note = transcribing
    transcribe.start_error = aws_error("BadRequestException", 400)
    make_poller().run_once()
    make_poller().run_once()
    assert_failed(aws, note, "transcription", "transcribe_failed")
    assert len(transcribe.starts) == 1  # a 4xx is never retried


@pytest.mark.parametrize(
    "error",
    [aws_error("InternalFailureException", 500), EndpointConnectionError(endpoint_url="fake")],
)
def test_server_error_on_start_is_retried_until_the_timeout(
    aws, transcribing, transcribe, make_poller, error
):
    _, note = transcribing
    transcribe.start_error = error
    make_poller().run_once()
    make_poller().run_once()
    assert len(transcribe.starts) == 2
    assert stored(aws, note["note_id"])["status"] == "transcribing"
    set_attributes(aws, note, stage_started_at=ago(minutes=61))
    make_poller().run_once()
    assert_failed(aws, note, "transcription", "transcribe_timeout")


@pytest.mark.parametrize("code", ["LimitExceededException", "ThrottlingException"])
def test_throttled_start_is_retried_until_the_timeout(
    aws, transcribing, transcribe, make_poller, code
):
    _, note = transcribing
    transcribe.start_error = aws_error(code, 400)  # AWS answers these with a 400
    make_poller().run_once()
    make_poller().run_once()
    assert len(transcribe.starts) == 2
    assert stored(aws, note["note_id"])["status"] == "transcribing"
    set_attributes(aws, note, stage_started_at=ago(minutes=61))
    make_poller().run_once()
    assert_failed(aws, note, "transcription", "transcribe_timeout")


def test_long_running_job_times_out(aws, transcribing, make_poller):
    _, note = transcribing
    set_attributes(aws, note, stage_started_at=ago(minutes=59))
    make_poller().run_once()
    assert stored(aws, note["note_id"])["status"] == "transcribing"
    set_attributes(aws, note, stage_started_at=ago(minutes=61))
    make_poller().run_once()
    assert_failed(aws, note, "transcription", "transcribe_timeout")


def test_job_finished_while_the_service_was_down_is_used(aws, transcribing, transcribe, make_poller):
    _, note = transcribing
    make_poller().run_once()
    transcribe.complete(*SPOKEN)
    set_attributes(aws, note, stage_started_at=ago(hours=5))
    make_poller().run_once()
    assert stored(aws, note["note_id"])["status"] == "summarizing"


def test_late_finished_job_survives_a_passing_error(
    client, aws, transcribing, transcribe, make_poller, monkeypatch
):
    _, note = transcribing
    make_poller().run_once()
    transcribe.complete(*SPOKEN)
    set_attributes(aws, note, stage_started_at=ago(hours=5))
    storage = client.app.state.storage
    with monkeypatch.context() as patch:

        def unavailable(key):
            raise aws_error("SlowDown", 503, "GetObject")

        patch.setattr(storage, "read", unavailable)
        make_poller().run_once()
    assert stored(aws, note["note_id"])["status"] == "transcribing"
    make_poller().run_once()
    assert stored(aws, note["note_id"])["status"] == "summarizing"


def test_recording_without_speech_fails(aws, transcribing, transcribe, make_poller):
    _, note = transcribing
    make_poller().run_once()
    transcribe.complete()
    make_poller().run_once()
    assert_failed(aws, note, "transcription", "no_speech")


@pytest.mark.parametrize("body", [b"not json", b"{}", b'{"results": {"items": [{}]}}'])
def test_unreadable_job_output_fails(aws, transcribing, transcribe, make_poller, body):
    _, note = transcribing
    make_poller().run_once()
    transcribe.complete(body=body)
    make_poller().run_once()
    assert_failed(aws, note, "transcription", "transcribe_failed")


def test_missing_job_output_fails(aws, transcribing, transcribe, make_poller):
    _, note = transcribing
    make_poller().run_once()
    transcribe.jobs[job_name(note)]["TranscriptionJobStatus"] = "COMPLETED"
    make_poller().run_once()
    assert_failed(aws, note, "transcription", "transcribe_failed")


# --- the summary ------------------------------------------------------------------------


def test_summary_is_saved_as_a_draft(client, aws, summarizing, ai, make_poller):
    patient_id, note = summarizing
    make_poller().run_once()
    (request,) = ai.requests
    assert str(request.url) == "http://localhost:8003/internal/summaries"
    assert (request.method, request.headers["X-Service-Secret"]) == ("POST", SECRET)
    assert json.loads(request.content) == {
        "note_id": note["note_id"],
        "transcript": [{"speaker": 1, "text": "ZZWORD."}, {"speaker": 2, "text": "reply"}],
    }
    body = client.get(f"/patients/{patient_id}/notes/{note['note_id']}", headers=therapist()).json()
    assert (body["status"], body["published"]) == ("draft", False)
    assert (body["text"], body["homework"]) == ("ZZSUMMARY", "ZZHOMEWORK one\ntask two")
    assert not {"processing", "lease_token", "lease_until"} & set(stored(aws, note["note_id"]))
    make_poller().run_once()
    assert len(ai.requests) == 1
    assert approve(client, patient_id, note["note_id"]).status_code == 200


def test_draft_without_homework_has_no_homework_attribute(aws, summarizing, ai, make_poller):
    _, note = summarizing
    ai.answers = [(200, {"summary": "short", "homework": []})]
    make_poller().run_once()
    item = stored(aws, note["note_id"])
    assert item["status"] == "draft" and "homework" not in item


def test_two_summarizers_save_one_draft(aws, summarizing, ai, make_poller):
    _, note = summarizing

    def second_poller_runs_meanwhile():
        make_poller().run_once()  # the lease is held: no second call
        return (200, GOOD)

    ai.answers = [second_poller_runs_meanwhile]
    make_poller().run_once()
    assert len(ai.requests) == 1
    assert stored(aws, note["note_id"])["status"] == "draft"


def test_summary_from_an_expired_lease_is_discarded(aws, summarizing, ai, make_poller):
    _, note = summarizing

    def lease_expires_and_another_poller_wins():
        set_attributes(aws, note, lease_until=ago(seconds=1))
        ai.answers = [(200, {"summary": "second", "homework": []})]
        make_poller().run_once()
        return (200, {"summary": "first", "homework": []})

    ai.answers = [lease_expires_and_another_poller_wins]
    make_poller().run_once()
    item = stored(aws, note["note_id"])
    assert (item["status"], item["text"]) == ("draft", "second")


@pytest.mark.parametrize(
    "failure",
    [(500, {}), (502, {}), (503, b"down"), httpx.ReadTimeout("slow"), httpx.ConnectError("down")],
)
def test_server_error_or_timeout_is_retried_in_the_same_claim(
    aws, summarizing, ai, make_poller, failure
):
    _, note = summarizing
    ai.answers = [failure, failure, (200, GOOD)]
    make_poller().run_once()
    item = stored(aws, note["note_id"])
    assert (item["status"], item["summary_tries"], len(ai.requests)) == ("draft", 3, 3)


def test_summary_fails_after_the_last_try(aws, summarizing, ai, make_poller):
    _, note = summarizing
    ai.answers = [(502, {})]
    make_poller().run_once()
    make_poller().run_once()
    assert len(ai.requests) == 3
    assert_failed(aws, note, "summary", "summary_failed")


@pytest.mark.parametrize("status", [400, 401, 404, 422, 429])
def test_client_error_fails_the_summary_at_once(aws, summarizing, ai, make_poller, status):
    _, note = summarizing
    ai.answers = [(status, {"detail": "no"})]
    make_poller().run_once()
    make_poller().run_once()
    assert len(ai.requests) == 1
    assert_failed(aws, note, "summary", "summary_failed")


@pytest.mark.parametrize(
    "body",
    [
        b"not json",
        {},
        {"summary": "", "homework": []},
        {"summary": "x" * 20_001, "homework": []},
        {"summary": 7, "homework": []},
        {"summary": "ok"},
        {"summary": "ok", "homework": None},
        {"summary": "ok", "homework": ["x"] * 21},
        {"summary": "ok", "homework": [""]},
        {"summary": "ok", "homework": ["x" * 501]},
        {"summary": "ok", "homework": ["two\nlines"]},
        {"summary": "ok", "homework": ["ends with a break\n"]},
        {"summary": "ok", "homework": [], "extra": 1},
    ],
)
def test_response_outside_the_contract_is_never_saved(aws, summarizing, ai, make_poller, body):
    _, note = summarizing
    ai.answers = [(200, body)]
    make_poller().run_once()
    assert len(ai.requests) == 1
    assert_failed(aws, note, "summary", "summary_invalid")


def test_restart_during_a_summary_waits_for_the_lease_and_has_the_tries_left(
    aws, summarizing, ai, make_poller
):
    _, note = summarizing
    # As left by a service that stopped in its second try.
    set_attributes(aws, note, summary_tries=2, lease_token="dead", lease_until=ago(seconds=-60))
    ai.answers = [(502, {})]
    make_poller().run_once()
    assert ai.requests == []
    set_attributes(aws, note, lease_until=ago(seconds=1))
    make_poller().run_once()
    assert len(ai.requests) == 1
    assert_failed(aws, note, "summary", "summary_failed")


def test_restart_after_the_last_try_fails_without_a_call(aws, summarizing, ai, make_poller):
    _, note = summarizing
    set_attributes(aws, note, summary_tries=3, lease_token="dead", lease_until=ago(seconds=1))
    make_poller().run_once()
    assert ai.requests == []
    assert_failed(aws, note, "summary", "summary_failed")


def test_tries_are_counted_from_the_claim_not_from_an_older_read(
    client, aws, summarizing, ai, make_poller, monkeypatch
):
    _, note = summarizing
    db = client.app.state.db
    claim = db.claim_summary

    def another_claim_used_every_try_first(*args):
        set_attributes(aws, note, summary_tries=3, lease_token="dead", lease_until=ago(seconds=1))
        return claim(*args)

    monkeypatch.setattr(db, "claim_summary", another_claim_used_every_try_first)
    make_poller().run_once()
    assert ai.requests == []
    assert_failed(aws, note, "summary", "summary_failed")


def test_lease_lasts_the_configured_time(aws, summarizing, ai, make_poller):
    _, note = summarizing
    seen = {}

    def look():
        seen.update(stored(aws, note["note_id"]))
        return (200, GOOD)

    ai.answers = [look]
    before = datetime.now(UTC)
    make_poller().run_once()
    lease = datetime.fromisoformat(seen["lease_until"]) - before
    assert timedelta(seconds=239) < lease < timedelta(seconds=245)
    assert seen["lease_token"] and seen["summary_tries"] == 1


def test_missing_transcript_fails_the_summary(aws, summarizing, ai, make_poller):
    _, note = summarizing
    aws.s3.delete_object(Bucket=aws.bucket, Key=transcript_key(note))
    make_poller().run_once()
    assert ai.requests == []
    assert_failed(aws, note, "summary", "summary_failed")


def test_without_the_service_secret_the_summary_waits(aws, summarizing, ai, make_poller):
    _, note = summarizing
    for secret in (None, SecretStr("")):
        make_poller(summary_service_secret=secret).run_once()
    item = stored(aws, note["note_id"])
    assert (item["status"], item["summary_tries"], ai.requests) == ("summarizing", 0, [])


# --- consent ----------------------------------------------------------------------------


def assert_withdrawn(aws, note: dict) -> None:
    item = stored(aws, note["note_id"])
    assert item["status"] == "withdrawn" and item.get("text") is None
    # Still in the index: its files are for the cleanup to delete.
    assert (item["cleanup_pending"], item["processing"]) == (True, "1")


@pytest.mark.parametrize("side", SIDES)
def test_withdrawn_recording_is_never_summarized(
    client, aws, summarizing, ai, make_poller, side
):
    patient_id, note = summarizing
    withdraw(client, patient_id, side)
    make_poller().run_once()
    make_poller().run_once()
    assert ai.requests == []
    assert_withdrawn(aws, note)


@pytest.mark.parametrize("side", SIDES)
def test_no_job_is_started_without_both_consents(
    client, aws, transcribing, transcribe, make_poller, side
):
    patient_id, note = transcribing
    withdraw(client, patient_id, side)
    make_poller().run_once()
    assert transcribe.starts == []
    assert_withdrawn(aws, note)


@pytest.mark.parametrize("side", SIDES)
def test_summary_arriving_after_withdrawal_is_discarded(
    client, aws, summarizing, ai, make_poller, side
):
    patient_id, note = summarizing

    def withdraw_during_the_call():
        withdraw(client, patient_id, side)
        return (200, GOOD)

    ai.answers = [withdraw_during_the_call]
    make_poller().run_once()
    assert_withdrawn(aws, note)
    assert stored(aws, note["note_id"]).get("homework") is None


def test_summary_is_discarded_even_if_consent_is_granted_again_meanwhile(
    client, aws, summarizing, ai, make_poller
):
    patient_id, note = summarizing

    def withdraw_and_grant_during_the_call():
        withdraw(client, patient_id, "patient")
        grant_both(client, patient_id)
        return (200, GOOD)

    ai.answers = [withdraw_and_grant_during_the_call]
    make_poller().run_once()
    assert_withdrawn(aws, note)


def test_poller_withdraws_a_recording_the_request_did_not_reach(
    aws, summarizing, ai, make_poller
):
    patient_id, note = summarizing
    # The flag only, as left by a service that stopped in the middle of a withdrawal.
    aws.patients.update_item(
        Key={"therapist_id": "dev-t1", "patient_id": patient_id},
        UpdateExpression="SET consent.patient.granted = :no",
        ExpressionAttributeValues={":no": False},
    )
    set_attributes(aws, note, text="synthetic summary", homework="synthetic task")
    make_poller().run_once()
    assert_withdrawn(aws, note)
    assert not {"text", "homework"} & set(stored(aws, note["note_id"]))
    assert ai.requests == []


def test_no_retry_after_withdrawal(client, aws, summarizing, ai, make_poller):
    patient_id, note = summarizing

    def withdraw_then_fail():
        withdraw(client, patient_id, "patient")
        return (502, {})

    ai.answers = [withdraw_then_fail]
    make_poller().run_once()
    assert len(ai.requests) == 1
    make_poller().run_once()
    assert_withdrawn(aws, note)


def test_transcript_arriving_after_withdrawal_is_not_used(
    client, aws, transcribing, transcribe, make_poller, monkeypatch
):
    patient_id, note = transcribing
    make_poller().run_once()
    transcribe.complete(*SPOKEN)
    read = client.app.state.storage.read

    def withdraw_then_read(key):
        withdraw(client, patient_id, "therapist")
        return read(key)

    monkeypatch.setattr(client.app.state.storage, "read", withdraw_then_read)
    make_poller().run_once()
    item = stored(aws, note["note_id"])
    assert item["status"] == "withdrawn" and "transcript_key" not in item


# --- the loop and hygiene ---------------------------------------------------------------


def test_one_broken_item_does_not_stop_the_others(client, aws, transcribing, transcribe, make_poller):
    _, first = transcribing
    patient_id = create_patient(client)
    second = audio_note(client, patient_id)
    put_file(aws, second["s3_key"])
    finish_upload(client, patient_id, second["note_id"])
    item = stored(aws, first["note_id"])
    del item["therapist_id"]
    aws.notes.put_item(Item=item)
    make_poller().run_once()
    assert [start["TranscriptionJobName"] for start in transcribe.starts] == [job_name(second)]


def test_loop_survives_a_missing_index_and_stops_when_told(
    client, make_poller, monkeypatch, caplog
):
    stop = threading.Event()
    passes = []

    def no_index(**query):  # what AWS answers; moto accepts any index name
        passes.append(query["IndexName"])
        if len(passes) == 2:
            stop.set()
        raise aws_error("ValidationException", 400, "Query")

    monkeypatch.setattr(client.app.state.db.client, "query", no_index)
    run_forever(make_poller(), 0.01, stop)
    assert passes == ["processing-index"] * 2
    assert "Poller pass failed with ValidationException" in caplog.text


def test_service_runs_the_poller_until_shutdown(monkeypatch):
    from fastapi.testclient import TestClient

    from main import create_app

    ran = threading.Event()
    monkeypatch.setenv("POLL_INTERVAL_SECONDS", "0.01")
    monkeypatch.setattr(Poller, "run_once", lambda self: ran.set())
    with TestClient(create_app()):
        assert ran.wait(5)
        (thread,) = [t for t in threading.enumerate() if t.name == "poller" and t.is_alive()]
    thread.join(5)
    assert not thread.is_alive()


def test_poller_logs_have_no_transcript_or_summary_text(
    aws, transcribing, transcribe, ai, make_poller, caplog, capsys
):
    _, note = transcribing
    with caplog.at_level(logging.DEBUG):
        make_poller().run_once()
        transcribe.complete(*SPOKEN)
        caplog.clear()  # the fake's own write is not the service's log
        make_poller().run_once()
        # An answer outside the contract is the case where a validation error would quote it.
        ai.answers = [(200, {**GOOD, "extra": "ZZEXTRA"})]
        make_poller().run_once()
    assert_failed(aws, note, "summary", "summary_invalid")
    output = caplog.text + "".join(capsys.readouterr())
    for secret in ("ZZWORD", "ZZSUMMARY", "ZZHOMEWORK", "ZZEXTRA", SECRET):
        assert secret not in output
