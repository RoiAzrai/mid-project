"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";

import { Alert } from "../../../../components/Alert";
import { Badge } from "../../../../components/Badge";
import buttonStyles from "../../../../components/Button.module.css";
import { EmptyState } from "../../../../components/EmptyState";
import type { MeetingView } from "../../../../lib/meetings";
import type { MeetingState } from "../../../../lib/missing-summaries";
import { isProcessing } from "../../../../lib/recordings";
import styles from "./patient.module.css";
import { PATIENT_TITLE_ID } from "./PatientTitle";
import { SessionRow, type Failure as SessionFailure } from "./Recordings";
import { SuccessDialog } from "./SuccessDialog";
import { NoteRow, type Failure as NoteFailure } from "./TherapistNoteList";

type Props = { patientId: string; meetings: MeetingView[]; refreshMs: number };

const STATE: Record<MeetingState, { text: string; tone: "success" | "pending" | "neutral" }> = {
  summary: { text: "יש סיכום", tone: "success" },
  processing: { text: "בעיבוד", tone: "pending" },
  none: { text: "אין סיכום", tone: "neutral" },
};

/** The new-summary page of one meeting (the page checks the id again). */
export const addSummaryHref = (patientId: string, slotId: string) => `/therapist/patients/${patientId}/new?appointment=${slotId}`;

/**
 * Every meeting that already started, newest first: when it was, whether it has a summary, a "הוסף סיכום" button when
 * it has none, the written summaries linked to it, and its consent and recording. Reloads on a timer while a recording is processed.
 */
export function Meetings({ patientId, meetings, refreshMs }: Props) {
  const router = useRouter();
  const [success, setSuccess] = useState<string | null>(null);
  const [sessionFailure, setSessionFailure] = useState<SessionFailure | null>(null);
  const [noteFailure, setNoteFailure] = useState<NoteFailure | null>(null);
  const processing = meetings.some((meeting) => meeting.session.recording && isProcessing(meeting.session.recording.status));

  useEffect(() => {
    if (!processing) return;
    const timer = setInterval(() => router.refresh(), refreshMs);
    return () => clearInterval(timer);
  }, [processing, refreshMs, router]);

  function done() {
    setSuccess(null);
    document.getElementById(PATIENT_TITLE_ID)?.focus();
  }

  if (meetings.length === 0) return <EmptyState>עדיין אין פגישה שהתקיימה עם המטופל/ת.</EmptyState>;
  return (
    <>
      {/* A deleted recording or note takes its row with it, so the list says why. */}
      {sessionFailure && !meetings.some((meeting) => meeting.session.key === sessionFailure.key) && <Alert tone="danger">{sessionFailure.message}</Alert>}
      {noteFailure && !meetings.some((meeting) => meeting.notes.some((note) => note.noteId === noteFailure.noteId)) && <Alert tone="danger">{noteFailure.message}</Alert>}
      <ul className={styles.meetings}>
        {meetings.map((meeting) => {
          const state = STATE[meeting.state];
          const title = `${meeting.session.day}, ${meeting.session.time}`;
          return (
            <li key={meeting.slotId} className={styles.meeting}>
              <div className={styles.meetingHead}>
                <h3 className={styles.title}>
                  {meeting.session.day}, <bdi dir="ltr">{meeting.session.time}</bdi>
                </h3>
                <span role="status">
                  <Badge tone={state.tone} busy={meeting.state === "processing"}>
                    {state.text}
                  </Badge>
                </span>
                {meeting.state === "none" && (
                  <Link
                    href={addSummaryHref(patientId, meeting.slotId)}
                    className={`${buttonStyles.button} ${buttonStyles.secondary} ${styles.addSummary}`}
                    aria-label={`הוסף סיכום: ${title}`}
                  >
                    הוסף סיכום
                  </Link>
                )}
              </div>
              {meeting.notes.length > 0 && (
                <ul className={styles.list}>
                  {meeting.notes.map((note) => (
                    <NoteRow key={note.noteId} patientId={patientId} note={note} onSuccess={setSuccess} onFailure={setNoteFailure} />
                  ))}
                </ul>
              )}
              <ul className={styles.sessions}>
                <SessionRow
                  key={meeting.session.key}
                  patientId={patientId}
                  session={meeting.session}
                  heading="הקלטה והסכמה להקלטה"
                  onSuccess={setSuccess}
                  onFailure={setSessionFailure}
                />
              </ul>
            </li>
          );
        })}
      </ul>
      {success && <SuccessDialog message={success} onDone={done} />}
    </>
  );
}
