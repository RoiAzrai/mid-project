"""The background work on recordings: Transcribe jobs, summaries, status changes and deletion.

All state is in DynamoDB and the job runs on in AWS, so after a restart the next pass continues.
Log lines hold note ids and error types only: an error message can quote patient text.
"""

import json
import logging
import threading
import uuid
from datetime import UTC, datetime, timedelta

from botocore.exceptions import ClientError
from fastapi import HTTPException

from config import Settings
from db import Database, utc_now
from storage import Storage
from summaries import SummaryClient, SummaryError
from transcript import speaker_turns

logger = logging.getLogger(__name__)

# GetTranscriptionJob answers a name it does not know with one of these.
NO_SUCH_JOB = ("BadRequestException", "NotFoundException")
# Answered with a 400, but they pass: tried again like a 5xx.
THROTTLED = ("LimitExceededException", "ThrottlingException")


def _error_name(exc: Exception) -> str:
    if isinstance(exc, ClientError):
        return exc.response["Error"]["Code"]
    return type(exc).__name__


class Poller:
    def __init__(
        self,
        settings: Settings,
        db: Database,
        storage: Storage,
        transcribe,
        summaries: SummaryClient,
    ):
        self._settings = settings
        self._db = db
        self._storage = storage
        self._transcribe = transcribe
        self._summaries = summaries

    def run_once(self) -> None:
        for key in self._db.list_processing():
            try:
                self._process(key)
            except HTTPException:
                # A consent was withdrawn, or the write collided: the next pass sees which.
                logger.warning("Poller: a write for %s was refused", key["sk"])
            except Exception as exc:
                logger.warning("Poller: %s failed with %s", key["sk"], _error_name(exc))

    def _process(self, key: dict) -> None:
        # The index is eventually consistent: act only on what the table says now.
        note = self._db.get_note(key["patient_id"], key["sk"])
        if note is None or "processing" not in note:
            return
        if note.get("cleanup_pending"):
            return self._cleanup(note)
        if note["status"] not in ("transcribing", "summarizing"):
            return
        if not self._consented(note):
            # A withdrawal that did not reach this note: the next pass deletes its files.
            self._db.mark_for_cleanup(note)
        elif note["status"] == "transcribing":
            self._transcription(note)
        else:
            self._summary(note)

    def _consented(self, note: dict) -> bool:
        patient = self._db.get_patient(note["therapist_id"], note["patient_id"])
        return all(patient["consent"][side]["granted"] for side in ("patient", "therapist"))

    def _fail(self, note: dict, stage: str, error_code: str, match: dict | None = None) -> None:
        self._db.update_recording(
            note,
            {"status": "failed", "failed_stage": stage, "error_code": error_code},
            match=match,
            remove=("processing", "lease_token", "lease_until"),
        )

    def _job_name(self, note: dict, attempt: int) -> str:
        return f"{self._settings.transcribe_job_prefix}{note['note_id']}-{attempt}"

    @staticmethod
    def _output_key(note: dict, attempt: int) -> str:
        return f"transcripts/{note['patient_id']}/{note['note_id']}/{attempt}.json"

    # --- cleanup after a withdrawal -----------------------------------------------------

    def _cleanup(self, note: dict) -> None:
        """Deletes the recording, its transcripts and its jobs. Repeated until none can come back."""
        # Read before deleting: a file posted after this is deleted by a later pass.
        lifetime = timedelta(seconds=self._settings.upload_url_ttl_seconds)
        form_expired = datetime.now(UTC) >= datetime.fromisoformat(note["created_at"]) + lifetime
        attempts = range(1, int(note.get("attempt") or 0) + 1)
        # Jobs before files: a job that has ended has already written its output.
        ended = [self._delete_job(self._job_name(note, attempt)) for attempt in attempts]
        if note.get("s3_key"):
            self._storage.delete(note["s3_key"])
        for attempt in attempts:
            self._storage.delete(self._output_key(note, attempt))
        if form_expired and all(ended):
            self._db.update_recording(
                note,
                {"files_deleted_at": utc_now()},
                remove=("s3_key", "transcript_key", "processing", "cleanup_pending"),
            )

    def _delete_job(self, name: str) -> bool:
        """False if the job is still running: it cannot be stopped or deleted."""
        job = self._find_job(name)
        if job is None:
            return True
        if job["TranscriptionJobStatus"] not in ("COMPLETED", "FAILED"):
            return False
        self._transcribe.delete_transcription_job(TranscriptionJobName=name)
        return True

    # --- transcribing -------------------------------------------------------------------

    def _transcription(self, note: dict) -> None:
        name = self._job_name(note, note["attempt"])
        output_key = self._output_key(note, note["attempt"])
        limit = timedelta(minutes=self._settings.transcribe_timeout_minutes)
        overdue = datetime.now(UTC) - datetime.fromisoformat(note["stage_started_at"]) > limit
        try:
            job = self._find_job(name) or self._start_job(name, note, output_key)
        except Exception:
            # AWS errors that may pass are tried again on the next pass, up to the timeout.
            if not overdue:
                raise
            return self._fail(note, "transcription", "transcribe_timeout")
        if job is None or job["TranscriptionJobStatus"] == "FAILED":
            self._fail(note, "transcription", "transcribe_failed")
        elif job["TranscriptionJobStatus"] == "COMPLETED":
            # Used however late: the service may have been down.
            self._transcribed(note, output_key)
        elif overdue:
            self._fail(note, "transcription", "transcribe_timeout")

    def _find_job(self, name: str) -> dict | None:
        try:
            response = self._transcribe.get_transcription_job(TranscriptionJobName=name)
        except ClientError as exc:
            if exc.response["Error"]["Code"] not in NO_SUCH_JOB:
                raise
            return None
        return response["TranscriptionJob"]

    def _start_job(self, name: str, note: dict, output_key: str) -> dict | None:
        """None if Transcribe refuses the job (a 4xx but throttling): never tried again."""
        bucket = self._storage.bucket
        try:
            return self._transcribe.start_transcription_job(
                TranscriptionJobName=name,
                LanguageCode=self._settings.transcribe_language_code,
                Media={"MediaFileUri": f"s3://{bucket}/{note['s3_key']}"},
                MediaFormat=note["s3_key"].rsplit(".", 1)[1],
                OutputBucketName=bucket,
                OutputKey=output_key,
                Settings={
                    "ShowSpeakerLabels": True,
                    "MaxSpeakerLabels": self._settings.transcribe_max_speakers,
                },
            )["TranscriptionJob"]
        except ClientError as exc:
            if exc.response["Error"]["Code"] == "ConflictException":  # already started
                return self._find_job(name)
            server_error = exc.response["ResponseMetadata"]["HTTPStatusCode"] >= 500
            if server_error or exc.response["Error"]["Code"] in THROTTLED:
                raise
            logger.warning("Poller: job %s refused with %s", name, _error_name(exc))
            return None

    def _transcribed(self, note: dict, output_key: str) -> None:
        raw = self._storage.read(output_key)
        try:
            turns = speaker_turns(json.loads(raw))
        except (TypeError, ValueError, KeyError):  # no object, or not Transcribe's output
            return self._fail(note, "transcription", "transcribe_failed")
        if not turns:
            return self._fail(note, "transcription", "no_speech")
        self._db.advance_audio_note(
            note["therapist_id"],
            note,
            "transcribing",
            {
                "status": "summarizing",
                "transcript_key": output_key,
                "stage_started_at": datetime.now(UTC).isoformat(timespec="microseconds"),
                "summary_tries": 0,
            },
        )

    # --- summarizing --------------------------------------------------------------------

    def _summary(self, note: dict) -> None:
        if not self._summaries.configured:
            logger.warning("Poller: SUMMARY_SERVICE_SECRET is not set, %s waits", note["sk"])
            return
        raw = self._storage.read(note["transcript_key"])
        if raw is None:
            return self._fail(note, "summary", "summary_failed")
        turns = speaker_turns(json.loads(raw))

        token = uuid.uuid4().hex
        lease = timedelta(seconds=self._settings.summary_lease_seconds)
        claimed = self._db.claim_summary(note, token, lease)
        if claimed is None:
            return
        claim = {"attempt": note["attempt"], "lease_token": token}
        error_code = "summary_failed"
        # The count is of calls already made, also by a claim that a restart cut short.
        for tries in range(int(claimed["summary_tries"]), self._settings.summary_max_tries):
            # Counted before the call, and only with both consents: nothing is sent without them.
            if not self._db.advance_audio_note(
                note["therapist_id"], note, "summarizing", {"summary_tries": tries + 1}, match=claim
            ):
                return
            try:
                result = self._summaries.summarize(note["note_id"], turns)
            except SummaryError as exc:
                logger.warning("Poller: no summary for %s, %s", note["sk"], exc.error_code)
                error_code = exc.error_code
                if exc.retry:
                    continue
                break
            return self._save_draft(note, result.summary, result.homework, claim)
        self._fail(note, "summary", error_code, match=claim)

    def _save_draft(self, note: dict, summary: str, homework: list[str], claim: dict) -> None:
        changes = {"status": "draft", "text": summary}
        remove = ["processing", "lease_token", "lease_until"]
        if homework:
            changes["homework"] = "\n".join(homework)
        else:
            remove.append("homework")
        self._db.advance_audio_note(
            note["therapist_id"], note, "summarizing", changes, match=claim, remove=remove
        )


def run_forever(poller: Poller, interval: float, stop: threading.Event) -> None:
    """One pass every `interval` seconds until `stop` is set. A failed pass is not the end."""
    while not stop.wait(interval):
        try:
            poller.run_once()
        except Exception as exc:
            logger.warning("Poller pass failed with %s", _error_name(exc))
