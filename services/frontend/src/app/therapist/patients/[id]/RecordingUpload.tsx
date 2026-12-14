"use client";

import { startTransition, useState } from "react";

import { Alert } from "../../../../components/Alert";
import { Button } from "../../../../components/Button";
import { ConsentControl } from "../../../../components/ConsentControl";
import { FileField } from "../../../../components/FileField";
import { AUDIO_ACCEPT, audioContentType, CONSENT_NOTICE, RECORDING_MESSAGES } from "../../../../lib/recordings";
import type { AppointmentConsent } from "../../../../lib/api/schemas";
import { holdReload } from "../../../../lib/version-reload";
import { setTherapistConsentAction } from "../../actions";
import styles from "./patient.module.css";
import { createRecordingUploadAction, finishRecordingUploadAction } from "./recording-actions";

type Props = {
  patientId: string;
  /** The meeting's slot id, already checked by the page. */
  appointmentId: string;
  /** Names the meeting in the buttons' accessible names, for example "פגישה מתאריך 1 בדצמבר 2026, 10:00". */
  title: string;
  consent: AppointmentConsent;
  /** Called once the file is uploaded and sent to processing. The caller owns what happens next: this component never refreshes the page, which would flip the meeting to "processing" under it. */
  onUploaded: () => void;
};

/**
 * Both sides' consent to recording one meeting, and the upload of the file (decision 50: it moved here from the
 * patient page, which no longer uploads). The checks are the ones the patient page had: a file is needed, of a
 * known type, not empty; the upload needs the consent of both sides; the file goes from the browser straight to S3.
 */
export function RecordingUpload({ patientId, appointmentId, title, consent, onUploaded }: Props) {
  const [file, setFile] = useState<File | null>(null);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // About the chosen file itself, shown under its card: gone as soon as another file is chosen or this one is removed.
  const [fileError, setFileError] = useState<string | null>(null);
  const consented = consent.patient && consent.therapist;

  /** The file goes from the browser straight to S3; the services only issue the form and are told. */
  async function send(chosen: File, contentType: string) {
    const created = await createRecordingUploadAction(patientId, appointmentId, contentType);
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
    onUploaded();
  }

  function upload() {
    if (!file) return setFileError(RECORDING_MESSAGES.noFile);
    const contentType = audioContentType(file.name);
    if (!contentType) return setFileError(RECORDING_MESSAGES.badType);
    if (file.size === 0) return setFileError(RECORDING_MESSAGES.emptyFile);
    setError(null);
    setFileError(null);
    setUploading(true);
    const letGo = holdReload(); // a new version waits until the upload ends
    // Not inside a transition: a long upload would hold back the navigation.
    void send(file, contentType)
      // A redirect to /login (401) has to reach Next's boundary.
      .catch((failure) =>
        startTransition(() => {
          throw failure;
        }),
      )
      .finally(() => {
        letGo();
        setUploading(false);
      });
  }

  return (
    <div className={styles.sessionBody}>
      <p className={styles.note}>{CONSENT_NOTICE}</p>
      <ConsentControl
        mine={consent.therapist}
        other={consent.patient}
        otherName="הסכמת המטופל/ת"
        locked={consent.locked}
        when={title}
        action={(give) => setTherapistConsentAction(patientId, appointmentId, give)}
      />
      {error && <Alert tone="danger">{error}</Alert>}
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
          onClick={upload}
          disabled={!consented}
          busy={uploading}
          aria-label={`העלאת ההקלטה: ${title}`}
        >
          העלאת ההקלטה
        </Button>
        {uploading && <p role="status">מעלה את הקובץ…</p>}
        {!consented && <p className={styles.note}>{RECORDING_MESSAGES.needsConsent}</p>}
      </div>
    </div>
  );
}

