"use client";

import { useRouter } from "next/navigation";
import { startTransition, useEffect, useRef, useState, useTransition } from "react";

import { Alert } from "../../../../components/Alert";
import { Badge } from "../../../../components/Badge";
import { Button } from "../../../../components/Button";
import { ConsentControl } from "../../../../components/ConsentControl";
import { ConfirmDialog } from "../../../../components/ConfirmDialog";
import { EmptyState } from "../../../../components/EmptyState";
import { FileField } from "../../../../components/FileField";
import { DownloadSummaryButton } from "../../../../components/summary/DownloadSummaryButton";
import { AI_RECORDING_LINE } from "../../../../lib/ai-text";
import type { Transcript } from "../../../../lib/api/schemas";
import {
  AUDIO_ACCEPT,
  audioContentType,
  CONSENT_LABEL,
  CONSENT_NOTICE,
  consentState,
  isProcessing,
  RECORDING_MESSAGES,
  RECORDING_SUCCESS,
  recordingErrorText,
  statusBadge,
  type RecordingView,
  type SessionView,
} from "../../../../lib/recordings";
import { NOTE_DELETE_TEXT, THERAPIST_SUCCESS } from "../../../../lib/therapist-text";
import { holdReload } from "../../../../lib/version-reload";
import { deleteNoteAction, publishNoteAction, setTherapistConsentAction } from "../../actions";
import styles from "./patient.module.css";
import { PATIENT_TITLE_ID } from "./PatientTitle";
import {
  approveRecordingAction,
  createRecordingUploadAction,
  finishRecordingUploadAction,
  loadAudioUrlAction,
  loadTranscriptAction,
} from "./recording-actions";
import { SuccessDialog } from "./SuccessDialog";
import { downloadTherapistSummaryAction } from "./summary-actions";
import { ShareControl } from "./TherapistNoteList";

type Props = { patientId: string; sessions: SessionView[]; refreshMs: number };

/** The appointments, their consents and recordings. Reloads on a timer while one is being processed. */
export function Recordings({ patientId, sessions, refreshMs }: Props) {
  const router = useRouter();
  const [success, setSuccess] = useState<string | null>(null);
  const [failure, setFailure] = useState<Failure | null>(null);
  const processing = sessions.some((session) => session.recording && isProcessing(session.recording.status));

  useEffect(() => {
    if (!processing) return;
    const timer = setInterval(() => router.refresh(), refreshMs);
    return () => clearInterval(timer);
  }, [processing, refreshMs, router]);

  function done() {
    setSuccess(null);
    document.getElementById(PATIENT_TITLE_ID)?.focus();
  }

  return (
    <>
      {/* A deleted recording of an appointment that is not booked takes its row with it, so the card says why. */}
      {failure && !sessions.some((session) => session.key === failure.key) && <Alert tone="danger">{failure.message}</Alert>}
      {sessions.length === 0 ? (
        <EmptyState>אין פגישות להצגה. אפשר להעלות הקלטה לפגישה שנקבעה, לאחר שהמטופל/ת והמטפל/ת הסכימו להקלטה.</EmptyState>
      ) : (
        <>
          <p className={styles.note}>{CONSENT_NOTICE}</p>
          <ul className={styles.sessions}>
            {sessions.map((session) => (
              <SessionRow key={session.key} patientId={patientId} session={session} onSuccess={setSuccess} onFailure={setFailure} />
            ))}
          </ul>
        </>
      )}
      {success && <SuccessDialog message={success} onDone={done} />}
    </>
  );
}

type Failure = { key: string; message: string };

type RowProps = {
  patientId: string;
  session: SessionView;
  onSuccess: (text: string) => void;
  onFailure: (failure: Failure) => void;
};

function SessionRow({ patientId, session, onSuccess, onFailure }: RowProps) {
  const router = useRouter();
  // Uncontrolled on purpose: the card keeps its open state across router.refresh(), because its key is the appointment.
  const [file, setFile] = useState<File | null>(null);
  const [uploading, setUploading] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // About the chosen file itself, shown under its card: gone as soon as another file is chosen or this one is removed.
  const [fileError, setFileError] = useState<string | null>(null);
  const [pending, startAction] = useTransition();
  // Which write is running: the spinner turns on its own button; the card's other buttons are only disabled.
  const [acting, setActing] = useState<string | null>(null);
  const working = pending ? acting : null;
  // The audio of one recording: a row that stays open can show another one after an upload, so it is keyed by note.
  const [audio, setAudio] = useState<Audio>({});
  const [, startLoading] = useTransition();
  const { recording, appointmentId, consent } = session;
  // Only a draft that waits for approval starts open. Decided once: approving it does not close the card.
  const [startsOpen] = useState(recording?.status === "draft");
  const opened = useRef(startsOpen);
  const ready = recording?.status === "draft" || recording?.status === "approved";
  // For an upload that is not confirmed yet. A confirmed recording does not depend on consent.
  const consented = consent.patient && consent.therapist;
  const title = `${session.day}, ${session.time}`;
  const hasDetails = recording !== null && recording.status !== "uploaded" && recording.status !== "withdrawn";
  const badge = recording && statusBadge(recording.status);

  /** The file goes from the browser straight to S3; the services only issue the form and are told. */
  async function send(slotId: string, chosen: File, contentType: string) {
    const created = await createRecordingUploadAction(patientId, slotId, contentType);
    if (!created.ok) return setError(created.message);

    const body = new FormData();
    for (const [name, value] of Object.entries(created.fields)) body.append(name, value);
    body.append("file", chosen); // S3 ignores any field after the file
    let response: Response;
    try {
      response = await fetch(created.url, { method: "POST", body });
    } catch {
      return setError(RECORDING_MESSAGES.uploadFailed);
    }
    if (!response.ok) {
      const tooLarge = (await response.text().catch(() => "")).includes("<Code>EntityTooLarge</Code>");
      return setError(tooLarge ? RECORDING_MESSAGES.tooLarge : RECORDING_MESSAGES.uploadFailed);
    }

    const finished = await finishRecordingUploadAction(patientId, created.noteId);
    if (!finished.ok) return setError(finished.message);
    setFile(null);
    onSuccess(RECORDING_SUCCESS.uploaded);
  }

  function upload(slotId: string) {
    if (!file) return setFileError(RECORDING_MESSAGES.noFile);
    const contentType = audioContentType(file.name);
    if (!contentType) return setFileError(RECORDING_MESSAGES.badType);
    if (file.size === 0) return setFileError(RECORDING_MESSAGES.emptyFile);
    setError(null);
    setFileError(null);
    setUploading(true);
    const letGo = holdReload(); // a new version waits until the upload ends
    // Not inside a transition: a long upload would hold back the status refresh and navigation.
    void send(slotId, file, contentType)
      // A redirect to /login (401) has to reach Next's boundary.
      .catch((failure) => startTransition(() => {
        throw failure;
      }))
      .finally(() => {
        letGo();
        setUploading(false);
        router.refresh();
      });
  }

  /** The recording, its transcript and its summary. The service removes the files, then the row. */
  function removeRecording() {
    setConfirming(false);
    if (!recording) return;
    act(async () => {
      const result = await deleteNoteAction(patientId, recording.noteId);
      if (!result.ok) onFailure({ key: session.key, message: result.message });
      return result;
    }, THERAPIST_SUCCESS.deleted, "delete");
  }

  /** A new short-lived link each time: an old one stops working. */
  function loadAudio(noteId: string) {
    setAudio({ noteId });
    startLoading(async () => {
      const result = await loadAudioUrlAction(patientId, noteId);
      setAudio(result.ok ? { noteId, url: result.url } : { noteId, error: result.message });
    });
  }

  // A card that starts open loads its audio now. So does an open one that gets another recording, once it has audio.
  useEffect(() => {
    if (opened.current && recording?.hasAudio && audio.noteId !== recording.noteId) loadAudio(recording.noteId);
  }, [recording?.noteId, recording?.hasAudio]);

  /** One write, then a reload: the row shows what the service holds, also after a failure. */
  function act(action: () => Promise<{ ok: true } | { ok: false; message: string }>, message: string, key: string) {
    setError(null);
    setActing(key);
    startAction(async () => {
      const result = await action();
      if (result.ok) onSuccess(message);
      else setError(result.message);
      router.refresh();
    });
  }

  return (
    <li id={recording ? `note-${recording.noteId}` : undefined} className={styles.sessionCard}>
      <details
        className={styles.session}
        open={startsOpen}
        onToggle={(event) => {
          // The browser also fires this for a card that starts open, which loaded on mount.
          if (event.currentTarget.open === opened.current) return;
          // Loaded on opening only, with a new short-lived link each time.
          opened.current = event.currentTarget.open;
          if (opened.current && recording?.hasAudio) loadAudio(recording.noteId);
        }}
      >
        <summary>
          <h3 className={styles.title}>
            {session.day}, <bdi dir="ltr">{session.time}</bdi>
          </h3>
          <span role="status">{badge ? <Badge tone={badge.tone} busy={recording !== null && isProcessing(recording.status)}>{badge.text}</Badge> : <span className={styles.kind}>אין הקלטה</span>}</span>
          <span className={styles.kind}>{CONSENT_LABEL[consentState(consent)]}</span>
        </summary>
        <div className={styles.sessionBody}>
          {appointmentId && (
            <ConsentControl
              mine={consent.therapist}
              other={consent.patient}
              otherName="הסכמת המטופל/ת"
              locked={consent.locked}
              when={title}
              action={(give) => setTherapistConsentAction(patientId, appointmentId, give)}
              secondary={ready}
            />
          )}
          {recording?.status === "failed" && <p className={styles.note}>{recordingErrorText(recording.errorCode)}</p>}
          {recording?.status === "withdrawn" && <p className={styles.note}>{RECORDING_MESSAGES.withdrawn}</p>}
          {recording?.filesDeleted && <p className={styles.note}>{RECORDING_MESSAGES.filesDeleted}</p>}
          {error && <Alert tone="danger">{error}</Alert>}
          {recording?.status === "uploaded" && (
            <div className={styles.upload}>
              <Button
                variant="secondary"
                onClick={() => act(() => finishRecordingUploadAction(patientId, recording.noteId), RECORDING_SUCCESS.processing, "continue")}
                disabled={uploading || pending || !consented}
                busy={working === "continue"}
                aria-label={`המשך לעיבוד: ${title}`}
              >
                המשך לעיבוד
              </Button>
            </div>
          )}
          {session.canUpload && appointmentId && (
            <div className={styles.upload}>
              <FileField
                id={`recording-file-${appointmentId}`}
                label="קובץ ההקלטה"
                accept={AUDIO_ACCEPT}
                disabled={uploading || !consented}
                file={file}
                error={fileError}
                onSelect={(chosen) => {
                  setFile(chosen);
                  setFileError(null);
                }}
              />
              {/* While the therapist's own consent is still to be given, that is the one primary action. */}
              <Button
                variant={consent.therapist || consent.locked ? "primary" : "secondary"}
                onClick={() => upload(appointmentId)}
                disabled={!consented}
                busy={uploading}
                aria-label={`העלאת ההקלטה: ${title}`}
              >
                העלאת ההקלטה
              </Button>
              {uploading && <p role="status">מעלה את הקובץ…</p>}
              {!consented && <p className={styles.note}>{RECORDING_MESSAGES.needsConsent}</p>}
            </div>
          )}
          {hasDetails && (
            <>
              {recording.hasAudio && (
                <Player
                  audio={audio.noteId === recording.noteId ? audio : {}}
                  onBroken={() => setAudio({ ...audio, broken: true })}
                  reload={() => loadAudio(recording.noteId)}
                />
              )}
              {recording.hasTranscript && <TranscriptView key={recording.noteId} patientId={patientId} noteId={recording.noteId} />}
              <Summary key={recording.noteId} patientId={patientId} recording={recording} title={title} pending={pending} working={working} act={act} />
            </>
          )}
          {recording?.removable && (
            <div className={styles.share}>
              <Button variant="danger" onClick={() => setConfirming(true)} disabled={pending} busy={working === "delete"} aria-label={`מחיקת ההקלטה: ${title}`}>
                מחק
              </Button>
            </div>
          )}
          {confirming && (
            <ConfirmDialog
              title={NOTE_DELETE_TEXT.title}
              confirmLabel={NOTE_DELETE_TEXT.confirm}
              onConfirm={removeRecording}
              onBack={() => setConfirming(false)}
            >
              <p>{NOTE_DELETE_TEXT.body}</p>
            </ConfirmDialog>
          )}
        </div>
      </details>
    </li>
  );
}

type Audio = { noteId?: string; url?: string; error?: string; broken?: boolean };

function Player({ audio, onBroken, reload }: { audio: Audio; onBroken: () => void; reload: () => void }) {
  if (audio.error) return <Alert tone="danger">{audio.error}</Alert>;
  if (!audio.url) return <p role="status">טוען את ההקלטה…</p>;
  return (
    <>
      <audio className={styles.player} controls preload="metadata" src={audio.url} onError={onBroken} aria-label="הקלטת הפגישה" />
      {audio.broken && (
        <>
          <Alert tone="danger">{RECORDING_MESSAGES.playback}</Alert>
          <Button variant="secondary" onClick={reload}>
            טעינת ההקלטה מחדש
          </Button>
        </>
      )}
    </>
  );
}

/** 75.4 → "1:15" */
const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, "0")}`;

/** Long, so it is read only when asked for. */
function TranscriptView({ patientId, noteId }: { patientId: string; noteId: string }) {
  const [segments, setSegments] = useState<Transcript["segments"] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, startLoading] = useTransition();

  function load() {
    setError(null);
    startLoading(async () => {
      const result = await loadTranscriptAction(patientId, noteId);
      if (result.ok) setSegments(result.segments);
      else setError(result.message);
    });
  }

  if (!segments) {
    return (
      <div className={styles.share}>
        {error && <Alert tone="danger">{error}</Alert>}
        <Button variant="secondary" onClick={load} busy={pending}>
          הצגת התמליל
        </Button>
      </div>
    );
  }
  return (
    <>
      <ol className={styles.transcript} tabIndex={0} aria-label="תמליל הפגישה">
        {segments.map((segment, at) => (
          <li key={at}>
            <span className={styles.speaker}>
              דובר/ת {segment.speaker} · <bdi dir="ltr">{clock(segment.start_seconds)}</bdi>
            </span>
            <p dir="auto" className={styles.text}>
              {segment.text}
            </p>
          </li>
        ))}
      </ol>
    </>
  );
}

type SummaryProps = {
  patientId: string;
  recording: RecordingView;
  title: string;
  pending: boolean;
  /** The write that is running, for the spinner. */
  working: string | null;
  act: (action: () => Promise<{ ok: true } | { ok: false; message: string }>, message: string, key: string) => void;
};

/** The summary as the model wrote it: approved as it is (no editing), then shared. */
function Summary({ patientId, recording, title, pending, working, act }: SummaryProps) {
  const [asking, setAsking] = useState(false);
  const { noteId, status } = recording;

  function publish(published: boolean) {
    setAsking(false);
    act(() => publishNoteAction(patientId, noteId, published), published ? THERAPIST_SUCCESS.shared : THERAPIST_SUCCESS.unshared, "share");
  }

  return (
    <>
      {recording.text && (
        <>
          <h4 className={styles.label}>סיכום הפגישה</h4>
          <p dir="auto" className={styles.text}>
            {recording.text}
          </p>
        </>
      )}
      {recording.homework && (
        <div className={styles.homework}>
          <h4 className={styles.label}>משימות לבית</h4>
          <p dir="auto" className={styles.text}>
            {recording.homework}
          </p>
        </div>
      )}
      {(recording.text || recording.homework) && <p className="ai-line">{AI_RECORDING_LINE}</p>}
      {status === "draft" && (
        <div className={styles.share}>
          <Button
            onClick={() => act(() => approveRecordingAction(patientId, noteId), RECORDING_SUCCESS.approved, "approve")}
            disabled={pending}
            busy={working === "approve"}
            aria-label={`אישור הסיכום: ${title}`}
          >
            אישור הסיכום
          </Button>
        </div>
      )}
      {status === "approved" && (
        <>
          <div className={styles.share}>{recording.published ? <Badge tone="success">שותף</Badge> : <Badge>פרטי</Badge>}</div>
          {/* Sharing is the next step until it is done; after that, the file. */}
          <ShareControl title={title} published={recording.published} pending={pending} working={working === "share"} asking={asking} setAsking={setAsking} publish={publish} primary />
          <div className={styles.share}>
            <DownloadSummaryButton
              ariaLabel={`הורדת הסיכום כ-PDF: ${title}`}
              variant={recording.published ? "primary" : "secondary"}
              load={() => downloadTherapistSummaryAction(patientId, noteId)}
            />
          </div>
        </>
      )}
    </>
  );
}
