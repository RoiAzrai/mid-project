"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition, type FormEvent } from "react";

import { Alert } from "../../../../components/Alert";
import { Badge } from "../../../../components/Badge";
import { Button } from "../../../../components/Button";
import { ConfirmDialog } from "../../../../components/ConfirmDialog";
import { EmptyState } from "../../../../components/EmptyState";
import { DownloadSummaryButton } from "../../../../components/summary/DownloadSummaryButton";
import { AI_FROM_BRIEF_LINE } from "../../../../lib/ai-text";
import {
  MAX_NOTE_LENGTH,
  NOTE_DELETE_TEXT,
  NOTE_EDIT_TEXT,
  THERAPIST_SUCCESS,
  type NoteView,
} from "../../../../lib/therapist-text";
import { deleteNoteAction, editNoteAction, publishNoteAction } from "../../actions";
import styles from "./patient.module.css";
import { PATIENT_TITLE_ID } from "./PatientTitle";
import { downloadTherapistSummaryAction } from "./summary-actions";
import { SuccessDialog } from "./SuccessDialog";

/** The notes, and the one dialog that says a share or unshare succeeded. */
export function PatientNotes({ patientId, notes }: { patientId: string; notes: NoteView[] }) {
  const [success, setSuccess] = useState<string | null>(null);
  const [failure, setFailure] = useState<Failure | null>(null);

  function done() {
    setSuccess(null);
    // The button that was used has been replaced by the opposite one, so focus the page heading.
    document.getElementById(PATIENT_TITLE_ID)?.focus();
  }

  return (
    <>
      {/* A note that is gone (404) takes its row and the row's message with it, so the list says it. */}
      {failure && !notes.some((note) => note.noteId === failure.noteId) && <Alert tone="danger">{failure.message}</Alert>}
      {notes.length === 0 ? (
        <EmptyState>אין סיכומים עדיין</EmptyState>
      ) : (
        <ul className={styles.list}>
          {notes.map((note) => (
            <NoteRow key={note.noteId} patientId={patientId} note={note} onSuccess={setSuccess} onFailure={setFailure} />
          ))}
        </ul>
      )}
      {success && <SuccessDialog message={success} onDone={done} />}
    </>
  );
}

type Failure = { noteId: string; message: string };

type NoteRowProps = {
  patientId: string;
  note: NoteView;
  onSuccess: (text: string) => void;
  onFailure: (failure: Failure) => void;
};

/** Collapsed until asked for. Sharing asks first; unsharing does not. A PDF has neither (FR9). */
function NoteRow({ patientId, note, onSuccess, onFailure }: NoteRowProps) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [asking, setAsking] = useState(false);
  const [editing, setEditing] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  // Which write is the delete: the spinner turns on its own button, the card's other buttons are only disabled.
  const [removing, setRemoving] = useState(false);
  const bodyId = `note-body-${note.noteId}`;

  function remove() {
    setConfirming(false);
    setError(null);
    setRemoving(true);
    startTransition(async () => {
      const result = await deleteNoteAction(patientId, note.noteId);
      if (result.ok) onSuccess(THERAPIST_SUCCESS.deleted);
      else {
        setError(result.message);
        onFailure({ noteId: note.noteId, message: result.message });
      }
      router.refresh(); // the note leaves the list, and a brief that cited it is removed
      setRemoving(false);
    });
  }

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
        {note.fromBrief && <Badge>נוצר מתקציר</Badge>}
        {note.published ? <Badge tone="success">שותף</Badge> : <Badge>פרטי</Badge>}
        <Button
          variant="secondary"
          className={styles.toggle}
          onClick={() => setOpen(!open)}
          aria-expanded={open}
          aria-controls={bodyId}
          aria-label={`תוכן הסיכום: ${note.title}`}
          title="תוכן הסיכום"
        >
          <svg className={styles.chevron} width="20" height="20" viewBox="0 0 20 20" fill="none" aria-hidden="true" focusable="false">
            <path d="M5 8l5 5 5-5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </Button>
      </div>
      <div id={bodyId} className={styles.body} hidden={!open}>
        {editing ? (
          <EditNote
            patientId={patientId}
            note={note}
            onSaved={(message) => {
              setEditing(false);
              onSuccess(message);
            }}
            onCancel={() => setEditing(false)}
            onFailure={onFailure}
          />
        ) : (
          <>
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
            {note.fromBrief && <p className="ai-line">{AI_FROM_BRIEF_LINE}</p>}
            {error && <Alert tone="danger">{error}</Alert>}
            {/* One row for every action of an open summary, in the order: file, share, edit, delete. */}
            {(note.printable || note.written || note.editable || note.removable) && (
              <div className={styles.noteActions}>
                {note.printable && (
                  <DownloadSummaryButton
                    ariaLabel={`הורדת הסיכום כ-PDF: ${note.title}`}
                    load={() => downloadTherapistSummaryAction(patientId, note.noteId)}
                  />
                )}
                {note.written && (
                  <ShareControl
                    title={note.title}
                    published={note.published}
                    pending={pending}
                    working={pending && !removing}
                    asking={asking}
                    setAsking={setAsking}
                    publish={publish}
                  />
                )}
                {note.editable && (
                  <Button variant="secondary" onClick={() => setEditing(true)} disabled={pending} aria-label={`עריכת הסיכום: ${note.title}`}>
                    ערוך
                  </Button>
                )}
                {note.removable && (
                  <Button variant="danger" onClick={() => setConfirming(true)} disabled={pending} busy={pending && removing} aria-label={`מחיקת הסיכום: ${note.title}`}>
                    מחק
                  </Button>
                )}
              </div>
            )}
            {confirming && (
              <ConfirmDialog
                title={NOTE_DELETE_TEXT.title}
                confirmLabel={NOTE_DELETE_TEXT.confirm}
                onConfirm={remove}
                onBack={() => setConfirming(false)}
              >
                <p>{NOTE_DELETE_TEXT.body}</p>
              </ConfirmDialog>
            )}
          </>
        )}
      </div>
    </li>
  );
}

/** The text and the homework of a written note. Saved as they are: both fields are always sent. */
function EditNote({
  patientId,
  note,
  onSaved,
  onCancel,
  onFailure,
}: {
  patientId: string;
  note: NoteView;
  onSaved: (message: string) => void;
  onCancel: () => void;
  onFailure: (failure: Failure) => void;
}) {
  const router = useRouter();
  const [text, setText] = useState(note.text ?? "");
  const [homework, setHomework] = useState(note.homework ?? "");
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  function save(event: FormEvent) {
    event.preventDefault();
    setError(null);
    startTransition(async () => {
      const result = await editNoteAction(patientId, note.noteId, { text, homework });
      if (result.ok) onSaved(note.published ? THERAPIST_SUCCESS.savedShared : THERAPIST_SUCCESS.saved);
      else {
        setError(result.message);
        onFailure({ noteId: note.noteId, message: result.message });
      }
      router.refresh(); // the row shows what the service holds, also after a failure
    });
  }

  return (
    <form className={styles.form} onSubmit={save} noValidate aria-label={`עריכת הסיכום: ${note.title}`}>
      {note.published && <p className={styles.note}>{NOTE_EDIT_TEXT.sharedNotice}</p>}
      {error && <Alert tone="danger">{error}</Alert>}
      <label className={styles.field}>
        <span className={styles.label}>תוכן הסיכום</span>
        <textarea
          className={styles.area}
          dir="auto"
          rows={6}
          maxLength={MAX_NOTE_LENGTH}
          value={text}
          onChange={(event) => setText(event.target.value)}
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
      <div className={styles.actions}>
        <Button type="submit" busy={pending}>
          {NOTE_EDIT_TEXT.save}
        </Button>
        <Button variant="secondary" onClick={onCancel} disabled={pending}>
          {NOTE_EDIT_TEXT.cancel}
        </Button>
      </div>
    </form>
  );
}

type ShareProps = {
  title: string;
  published: boolean;
  pending: boolean;
  /** The spinner: this control's own write. `pending` also holds the card's other writes, which only disable it. */
  working?: boolean;
  asking: boolean;
  setAsking: (asking: boolean) => void;
  publish: (published: boolean) => void;
  /** Set where sharing is the card's main action. */
  primary?: boolean;
};

/** Share with the patient (asks first) or stop sharing. Also used for an approved recording summary. */
export function ShareControl({ title, published, pending, working = pending, asking, setAsking, publish, primary = false }: ShareProps) {
  return (
    <div className={styles.share}>
      {published ? (
        <Button variant="quiet" onClick={() => publish(false)} disabled={pending} busy={working} aria-label={`ביטול השיתוף: ${title}`}>
          ביטול השיתוף
        </Button>
      ) : asking ? (
        <div role="group" aria-label={`אישור שיתוף: ${title}`} className={styles.confirm}>
          <p>לשתף עם המטופל/ת?</p>
          <Button onClick={() => publish(true)} disabled={pending} busy={working}>
            אישור
          </Button>
          <Button variant="secondary" onClick={() => setAsking(false)} disabled={pending}>
            ביטול
          </Button>
        </div>
      ) : (
        <Button variant={primary ? "primary" : "secondary"} onClick={() => setAsking(true)} aria-label={`שיתוף עם המטופל/ת: ${title}`}>
          שיתוף עם המטופל/ת
        </Button>
      )}
    </div>
  );
}
