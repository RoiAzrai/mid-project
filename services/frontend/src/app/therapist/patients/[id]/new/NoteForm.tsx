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
};

/** Text and optional homework. A note has no title or session date. What was typed stays on a failure. */
export function NoteForm({ patientId, initialText = "", fromBrief = false }: Props) {
  const router = useRouter();
  const [text, setText] = useState(initialText);
  const [homework, setHomework] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [pending, startTransition] = useTransition();
  const patientPage = `/therapist/patients/${patientId}`;
  const busy = pending || saved; // a saved note is not sent a second time

  function save(event: FormEvent) {
    event.preventDefault();
    if (!text.trim()) {
      setError(THERAPIST_MESSAGES.emptyText);
      return;
    }
    setError(null);
    startTransition(async () => {
      const result = await createNoteAction(patientId, { text, homework, fromBrief });
      if (!result.ok) {
        setError(result.message);
        return;
      }
      setSaved(true);
    });
  }

  function done() {
    focusTitleOnArrival();
    router.replace(patientPage); // the new note is at the top of the list
  }

  return (
    <>
      <form className={styles.form} onSubmit={save} noValidate aria-labelledby="new-note-title">
        {error && (
          <Alert tone="danger" id="new-note-error">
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
            aria-describedby={error ? "new-note-error" : undefined}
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
          <Button type="submit" disabled={busy} aria-busy={pending}>
            שמירת הסיכום
          </Button>
          <Link href={patientPage}>ביטול</Link>
        </div>
      </form>
      {saved && <SuccessDialog message={THERAPIST_SUCCESS.saved} onDone={done} />}
    </>
  );
}
