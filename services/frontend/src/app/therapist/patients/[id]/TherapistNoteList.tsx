"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

import { Alert } from "../../../../components/Alert";
import { Badge } from "../../../../components/Badge";
import { Button } from "../../../../components/Button";
import { EmptyState } from "../../../../components/EmptyState";
import { THERAPIST_SUCCESS, type NoteView } from "../../../../lib/therapist-text";
import { publishNoteAction } from "../../actions";
import { NoteForm } from "./NoteForm";
import styles from "./patient.module.css";

type Actions = { onStart: () => void; onSuccess: (text: string) => void };

/** The new-note form and the notes, with one success banner for both. The next action clears it. */
export function PatientNotes({ patientId, notes }: { patientId: string; notes: NoteView[] }) {
  const [success, setSuccess] = useState<string | null>(null);
  const clear = () => setSuccess(null);

  return (
    <>
      {/* Always in the page, so a screen reader announces what is put into it. */}
      <div aria-live="polite" className={styles.live}>
        {success && <Alert tone="success">{success}</Alert>}
      </div>
      <NoteForm patientId={patientId} onStart={clear} onSaved={() => setSuccess(THERAPIST_SUCCESS.saved)} />
      <h2 className={styles.heading}>סיכומים</h2>
      {notes.length === 0 ? (
        <EmptyState>אין סיכומים עדיין</EmptyState>
      ) : (
        <ul className={styles.list}>
          {notes.map((note) => (
            <NoteRow key={note.noteId} patientId={patientId} note={note} onStart={clear} onSuccess={setSuccess} />
          ))}
        </ul>
      )}
    </>
  );
}

/** Sharing asks first; unsharing does not. Only a written note has either control (FR9). */
function NoteRow({ patientId, note, onStart, onSuccess }: { patientId: string; note: NoteView } & Actions) {
  const router = useRouter();
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  function publish(published: boolean) {
    setError(null);
    onStart();
    startTransition(async () => {
      const result = await publishNoteAction(patientId, note.noteId, published);
      if (result.ok) onSuccess(published ? THERAPIST_SUCCESS.shared : THERAPIST_SUCCESS.unshared);
      else setError(result.message);
      setAsking(false);
      router.refresh(); // the badge shows what the service holds, also after a failure
    });
  }

  return (
    <li className={styles.item}>
      <div className={styles.row}>
        <h3 className={styles.title}>{note.title}</h3>
        <span className={styles.kind}>{note.kind}</span>
        {note.published ? <Badge tone="success">פורסם למטופל/ת</Badge> : <Badge>פרטי</Badge>}
      </div>
      {note.text && (
        <p dir="auto" className={styles.text}>
          {note.text}
        </p>
      )}
      {note.homework && (
        <>
          <h4 className={styles.label}>משימות לבית</h4>
          <p dir="auto" className={styles.text}>
            {note.homework}
          </p>
        </>
      )}
      {error && <Alert tone="danger">{error}</Alert>}
      {note.written &&
        (note.published ? (
          <Button variant="quiet" onClick={() => publish(false)} disabled={pending} aria-busy={pending} aria-label={`ביטול השיתוף: ${note.title}`}>
            ביטול השיתוף
          </Button>
        ) : asking ? (
          <div role="group" aria-label={`אישור שיתוף: ${note.title}`} className={styles.confirm}>
            <p>לשתף עם המטופל/ת?</p>
            <Button onClick={() => publish(true)} disabled={pending} aria-busy={pending}>
              אישור
            </Button>
            <Button variant="quiet" onClick={() => setAsking(false)} disabled={pending}>
              ביטול
            </Button>
          </div>
        ) : (
          <Button variant="secondary" onClick={() => { onStart(); setAsking(true); }} aria-label={`שיתוף עם המטופל/ת: ${note.title}`}>
            שיתוף עם המטופל/ת
          </Button>
        ))}
    </li>
  );
}
