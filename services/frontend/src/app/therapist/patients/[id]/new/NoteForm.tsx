"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition, type FormEvent } from "react";

import { Alert } from "../../../../../components/Alert";
import { Button } from "../../../../../components/Button";
import { markReplace } from "../../../../../lib/back-stack";
import { MAX_NOTE_LENGTH, THERAPIST_MESSAGES, THERAPIST_SUCCESS } from "../../../../../lib/therapist-text";
import { createNoteAction } from "../../../actions";
import styles from "../patient.module.css";
import { focusTitleOnArrival } from "../PatientTitle";
import { SuccessDialog } from "../SuccessDialog";

/** A meeting the therapist can pick, as the page built it: the slot id and its text. Only meetings without a summary are offered. */
export type MeetingOption = { slotId: string; label: string };

type Props = {
  patientId: string;
  /** The meeting this summary is for (a slot id the page has checked). Without it the form asks for one. */
  appointmentId?: string;
  /** The patient's meetings that already started and have no summary, newest first: the choices when there is no `appointmentId`. */
  meetings?: MeetingOption[];
};

/**
 * Text and optional homework, for one meeting. Every summary belongs to one meeting: without the page's meeting a choice
 * is required, and the save button stays off until one is made. A note has no title. What was typed stays on a failure.
 */
export function NoteForm({ patientId, appointmentId, meetings = [] }: Props) {
  const router = useRouter();
  const [text, setText] = useState("");
  const [homework, setHomework] = useState("");
  const [chosen, setChosen] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [pending, startTransition] = useTransition();
  const patientPage = `/therapist/patients/${patientId}`;
  const meeting = appointmentId ?? chosen;
  const busy = pending || saved; // a saved note is not sent a second time
  const errorId = "new-note-error";

  function save(event: FormEvent) {
    event.preventDefault();
    if (!meeting) {
      setError(THERAPIST_MESSAGES.meetingMissing);
      return;
    }
    if (!text.trim()) {
      setError(THERAPIST_MESSAGES.emptyText);
      return;
    }
    setError(null);
    startTransition(async () => {
      const result = await createNoteAction(patientId, { text, homework, appointmentId: meeting });
      if (!result.ok) {
        setError(result.message);
        return;
      }
      setSaved(true);
    });
  }

  function done() {
    focusTitleOnArrival();
    markReplace(); // the back button must not return to this form
    router.replace(patientPage); // the meeting's row shows the new summary
  }

  return (
    <>
      <form className={styles.form} onSubmit={save} noValidate aria-labelledby="new-note-title">
        {error && (
          <Alert tone="danger" id={errorId}>
            {error}
          </Alert>
        )}
        {!appointmentId && (
          <label className={styles.field}>
            <span className={styles.label}>הפגישה שהסיכום שייך אליה</span>
            <select
              className={`${styles.area} ${styles.select}`}
              required
              aria-required="true"
              value={chosen}
              onChange={(event) => setChosen(event.target.value)}
              disabled={busy}
            >
              <option value="" disabled>
                בחרו פגישה
              </option>
              {meetings.map((option) => (
                <option key={option.slotId} value={option.slotId}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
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
          <Button type="submit" disabled={busy || !meeting} busy={pending}>
            שמירת הסיכום
          </Button>
          <Link href={patientPage} className="tap-link">
            ביטול
          </Link>
        </div>
      </form>
      {saved && <SuccessDialog message={THERAPIST_SUCCESS.saved} onDone={done} />}
    </>
  );
}
