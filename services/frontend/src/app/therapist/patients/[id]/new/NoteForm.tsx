"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition, type FormEvent } from "react";

import { Alert } from "../../../../../components/Alert";
import { Button } from "../../../../../components/Button";
import { MAX_NOTE_LENGTH, THERAPIST_MESSAGES, THERAPIST_SUCCESS } from "../../../../../lib/therapist-text";
import { createNoteAction } from "../../../actions";
import styles from "../patient.module.css";
import { focusTitleOnArrival } from "../PatientTitle";
import { SuccessDialog } from "../SuccessDialog";

type Props = {
  patientId: string;
  /** What the form starts with. */
  initialText?: string;
  /** The text came from a brief: the saved note is marked so. */
  fromBrief?: boolean;
  /** The meeting this summary is for (a slot id the page has checked). Only the /new page sets it. */
  appointmentId?: string;
  /** Set where the form is part of another screen (the assistant chat): it says what happened
   * there, and the page stays. Without them the form goes back to the patient page. */
  onSaved?: () => void;
  onCancel?: () => void;
  /** The id of the heading that names the form. */
  labelledBy?: string;
};

/** Text and optional homework. A note has no title or session date. What was typed stays on a failure. */
export function NoteForm({ patientId, initialText = "", fromBrief = false, appointmentId, onSaved, onCancel, labelledBy = "new-note-title" }: Props) {
  const router = useRouter();
  const [text, setText] = useState(initialText);
  const [homework, setHomework] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [pending, startTransition] = useTransition();
  const patientPage = `/therapist/patients/${patientId}`;
  const busy = pending || saved; // a saved note is not sent a second time
  const errorId = `${labelledBy}-error`;

  function save(event: FormEvent) {
    event.preventDefault();
    if (!text.trim()) {
      setError(THERAPIST_MESSAGES.emptyText);
      return;
    }
    setError(null);
    startTransition(async () => {
      const result = await createNoteAction(patientId, { text, homework, fromBrief, ...(appointmentId ? { appointmentId } : {}) });
      if (!result.ok) {
        setError(result.message);
        return;
      }
      setSaved(true);
      onSaved?.();
    });
  }

  function done() {
    focusTitleOnArrival();
    router.replace(patientPage); // the new note is at the top of the list
  }

  return (
    <>
      <form className={styles.form} onSubmit={save} noValidate aria-labelledby={labelledBy}>
        {error && (
          <Alert tone="danger" id={errorId}>
            {error}
          </Alert>
        )}
        <label className={styles.field}>
          <span className={styles.label}>תוכן הסיכום</span>
          <textarea
            className={styles.area}
            dir="auto"
            rows={6}
            maxLength={MAX_NOTE_LENGTH}
            value={text}
            onChange={(event) => setText(event.target.value)}
            aria-describedby={error ? errorId : undefined}
            disabled={busy}
          />
        </label>
        <label className={styles.field}>
          <span className={styles.label}>משימות לבית (לא חובה)</span>
          <textarea
            className={styles.area}
            dir="auto"
            rows={3}
            maxLength={MAX_NOTE_LENGTH}
            value={homework}
            onChange={(event) => setHomework(event.target.value)}
            disabled={busy}
          />
        </label>
        <div className={styles.actions}>
          <Button type="submit" disabled={busy} busy={pending}>
            שמירת הסיכום
          </Button>
          {onCancel ? (
            <Button variant="secondary" onClick={onCancel} disabled={busy}>
              ביטול
            </Button>
          ) : (
            <Link href={patientPage} className="tap-link">
              ביטול
            </Link>
          )}
        </div>
      </form>
      {saved && !onSaved && <SuccessDialog message={THERAPIST_SUCCESS.saved} onDone={done} />}
    </>
  );
}
