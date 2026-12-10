"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

import { Alert } from "../../../../components/Alert";
import { Badge } from "../../../../components/Badge";
import { Button } from "../../../../components/Button";
import { EmptyState } from "../../../../components/EmptyState";
import { DownloadSummaryButton } from "../../../../components/summary/DownloadSummaryButton";
import { THERAPIST_SUCCESS, type NoteView } from "../../../../lib/therapist-text";
import { publishNoteAction } from "../../actions";
import styles from "./patient.module.css";
import { PATIENT_TITLE_ID } from "./PatientTitle";
import { downloadTherapistSummaryAction } from "./summary-actions";
import { SuccessDialog } from "./SuccessDialog";

/** The notes, and the one dialog that says a share or unshare succeeded. */
export function PatientNotes({ patientId, notes }: { patientId: string; notes: NoteView[] }) {
  const [success, setSuccess] = useState<string | null>(null);

  function done() {
    setSuccess(null);
    // The button that was used has been replaced by the opposite one, so focus the page heading.
    document.getElementById(PATIENT_TITLE_ID)?.focus();
  }

  return (
    <>
      {notes.length === 0 ? (
        <EmptyState>אין סיכומים עדיין</EmptyState>
      ) : (
        <ul className={styles.list}>
          {notes.map((note) => (
            <NoteRow key={note.noteId} patientId={patientId} note={note} onSuccess={setSuccess} />
          ))}
        </ul>
      )}
      {success && <SuccessDialog message={success} onDone={done} />}
    </>
  );
}

/** Collapsed until asked for. Sharing asks first; unsharing does not. A PDF has neither (FR9). */
function NoteRow({ patientId, note, onSuccess }: { patientId: string; note: NoteView; onSuccess: (text: string) => void }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const bodyId = `note-body-${note.noteId}`;

  function publish(published: boolean) {
    setError(null);
    startTransition(async () => {
      const result = await publishNoteAction(patientId, note.noteId, published);
      if (result.ok) onSuccess(published ? THERAPIST_SUCCESS.shared : THERAPIST_SUCCESS.unshared);
      else setError(result.message);
      setAsking(false);
      router.refresh(); // the badge shows what the service holds, also after a failure
    });
  }

  return (
    <li id={`note-${note.noteId}`} className={styles.item}>
      <div className={styles.row}>
        <h3 className={styles.title}>
          {note.day}, <bdi dir="ltr">{note.time}</bdi>
        </h3>
        <span className={styles.kind}>{note.kind}</span>
        {note.published ? <Badge tone="success">שותף</Badge> : <Badge>פרטי</Badge>}
        <Button
          variant="secondary"
          className={styles.toggle}
          onClick={() => setOpen(!open)}
          aria-expanded={open}
          aria-controls={bodyId}
          aria-label={`תוכן הסיכום: ${note.title}`}
        >
          תוכן הסיכום<span aria-hidden="true">{open ? "▴" : "▾"}</span>
        </Button>
      </div>
      <div id={bodyId} className={styles.body} hidden={!open}>
        {note.text && (
          <p dir="auto" className={styles.text}>
            {note.text}
          </p>
        )}
        {note.homework && (
          <div className={styles.homework}>
            <h4 className={styles.label}>משימות לבית</h4>
            <p dir="auto" className={styles.text}>
              {note.homework}
            </p>
          </div>
        )}
        {note.printable && (
          <DownloadSummaryButton
            ariaLabel={`הורדת הסיכום כ-PDF: ${note.title}`}
            load={() => downloadTherapistSummaryAction(patientId, note.noteId)}
          />
        )}
        {error && <Alert tone="danger">{error}</Alert>}
        {note.written && (
          <ShareControl
            title={note.title}
            published={note.published}
            pending={pending}
            asking={asking}
            setAsking={setAsking}
            publish={publish}
          />
        )}
      </div>
    </li>
  );
}

type ShareProps = {
  title: string;
  published: boolean;
  pending: boolean;
  asking: boolean;
  setAsking: (asking: boolean) => void;
  publish: (published: boolean) => void;
};

/** Share with the patient (asks first) or stop sharing. Also used for an approved recording summary. */
export function ShareControl({ title, published, pending, asking, setAsking, publish }: ShareProps) {
  return (
    <div className={styles.share}>
      {published ? (
        <Button variant="quiet" onClick={() => publish(false)} disabled={pending} aria-busy={pending} aria-label={`ביטול השיתוף: ${title}`}>
          ביטול השיתוף
        </Button>
      ) : asking ? (
        <div role="group" aria-label={`אישור שיתוף: ${title}`} className={styles.confirm}>
          <p>לשתף עם המטופל/ת?</p>
          <Button onClick={() => publish(true)} disabled={pending} aria-busy={pending}>
            אישור
          </Button>
          <Button variant="quiet" onClick={() => setAsking(false)} disabled={pending}>
            ביטול
          </Button>
        </div>
      ) : (
        <Button variant="secondary" onClick={() => setAsking(true)} aria-label={`שיתוף עם המטופל/ת: ${title}`}>
          שיתוף עם המטופל/ת
        </Button>
      )}
    </div>
  );
}
