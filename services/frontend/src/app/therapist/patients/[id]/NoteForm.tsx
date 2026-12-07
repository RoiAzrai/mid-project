"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition, type FormEvent } from "react";

import { Alert } from "../../../../components/Alert";
import { Button } from "../../../../components/Button";
import { MAX_NOTE_LENGTH, THERAPIST_MESSAGES } from "../../../../lib/therapist-text";
import { createNoteAction } from "../../actions";
import styles from "./patient.module.css";

type Props = { patientId: string; onStart: () => void; onSaved: () => void };

/** Text and optional homework. A note has no title or session date. What was typed stays on a failure. */
export function NoteForm({ patientId, onStart, onSaved }: Props) {
  const router = useRouter();
  const [text, setText] = useState("");
  const [homework, setHomework] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  function save(event: FormEvent) {
    event.preventDefault();
    onStart();
    if (!text.trim()) {
      setError(THERAPIST_MESSAGES.emptyText);
      return;
    }
    setError(null);
    startTransition(async () => {
      const result = await createNoteAction(patientId, { text, homework });
      if (!result.ok) {
        setError(result.message);
        return;
      }
      setText("");
      setHomework("");
      onSaved();
      router.refresh(); // the new note appears at the top of the list
    });
  }

  return (
    <form className={styles.form} onSubmit={save} noValidate aria-labelledby="new-note-title">
      <h2 id="new-note-title" className={styles.heading}>
        סיכום חדש
      </h2>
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
          disabled={pending}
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
          disabled={pending}
        />
      </label>
      <div>
        <Button type="submit" disabled={pending} aria-busy={pending}>
          שמירת הסיכום
        </Button>
      </div>
    </form>
  );
}
