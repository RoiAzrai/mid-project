"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";

import { Alert } from "../../../../components/Alert";
import { Badge } from "../../../../components/Badge";
import buttonStyles from "../../../../components/Button.module.css";
import { ChevronToggle } from "../../../../components/ChevronToggle";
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
 * What a meeting row can open. Written summaries, a recording, or a consent already given (so it can still be withdrawn).
 * A meeting with none of these has no chevron; consent is then given where the recording is uploaded.
 */
export const hasDetails = (meeting: MeetingView): boolean =>
  meeting.notes.length > 0 || meeting.session.recording !== null || meeting.session.consent.patient || meeting.session.consent.therapist;

/**
 * Every meeting that already started, newest first, as one compact row: when it was, whether it has a summary, a
 * "ממתין לאישור" badge for a draft and a "הוסף סיכום" button when it has none. Everything else (the written summaries
 * linked to it, its consent and its recording) is in details under the row, closed until the chevron opens them.
 * Reloads on a timer while a recording is processed.
 */
export function Meetings({ patientId, meetings, refreshMs }: Props) {
  const router = useRouter();
  const [success, setSuccess] = useState<string | null>(null);
  const [sessionFailure, setSessionFailure] = useState<SessionFailure | null>(null);
  const [noteFailure, setNoteFailure] = useState<NoteFailure | null>(null);
  // The slot ids of the rows whose details are open: closed by default.
  const [open, setOpen] = useState<string[]>([]);
  const processing = meetings.some((meeting) => meeting.session.recording && isProcessing(meeting.session.recording.status));

  useEffect(() => {
    if (!processing) return;
    const timer = setInterval(() => router.refresh(), refreshMs);
    return () => clearInterval(timer);
  }, [processing, refreshMs, router]);

  // A link to a note or a recording (from a source of the brief) opens the row that holds it.
  useEffect(() => {
    if (typeof window === "undefined") return;
    const fromHash = () => {
      let id = "";
      try {
        id = decodeURIComponent(window.location.hash);
      } catch {
        return;
      }
      if (!id.startsWith("#note-")) return;
      const noteId = id.slice("#note-".length);
      const meeting = meetings.find((one) => one.session.recording?.noteId === noteId || one.notes.some((note) => note.noteId === noteId));
      if (!meeting || !hasDetails(meeting)) return;
      setOpen((now) => (now.includes(meeting.slotId) ? now : [...now, meeting.slotId]));
      requestAnimationFrame(() => document.getElementById(`note-${noteId}`)?.scrollIntoView?.());
    };
    fromHash();
    window.addEventListener("hashchange", fromHash);
    return () => window.removeEventListener("hashchange", fromHash);
  }, []);

  function toggle(slotId: string) {
    setOpen((now) => (now.includes(slotId) ? now.filter((id) => id !== slotId) : [...now, slotId]));
  }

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
          const details = hasDetails(meeting);
          const isOpen = open.includes(meeting.slotId);
          const detailsId = `meeting-details-${meeting.slotId}`;
          return (
            <li key={meeting.slotId} className={styles.meeting}>
              <div className={styles.meetingHead}>
                <h3 className={`${styles.title} ${styles.meetingTitle}`}>
                  {meeting.session.day}, <bdi dir="ltr">{meeting.session.time}</bdi>
                </h3>
                <span role="status" className={styles.meetingChips}>
                  <Badge tone={state.tone} busy={meeting.state === "processing"}>
                    {state.text}
                  </Badge>
                  {meeting.session.recording?.status === "draft" && (
                    <Badge tone="warning" compact>
                      ממתין לאישור
                    </Badge>
                  )}
                </span>
                <span className={styles.meetingActions}>
                  {meeting.state === "none" && (
                    <Link
                      href={addSummaryHref(patientId, meeting.slotId)}
                      className={`${buttonStyles.button} ${buttonStyles.secondary} ${styles.addSummary}`}
                      aria-label={`הוסף סיכום: ${title}`}
                    >
                      הוסף סיכום
                    </Link>
                  )}
                  {details && <ChevronToggle open={isOpen} onToggle={() => toggle(meeting.slotId)} controls={detailsId} label={`פרטי הפגישה: ${title}`} />}
                </span>
              </div>
              {details && (
                <div id={detailsId} className={styles.meetingDetails} hidden={!isOpen}>
                  {meeting.notes.length > 0 && (
                    <ul className={styles.list}>
                      {meeting.notes.map((note) => (
                        <NoteRow key={note.noteId} patientId={patientId} note={note} onSuccess={setSuccess} onFailure={setNoteFailure} />
                      ))}
                    </ul>
                  )}
                  <ul className={styles.sessions}>
                    <SessionRow key={meeting.session.key} patientId={patientId} session={meeting.session} inRow={{ open: isOpen }} onSuccess={setSuccess} onFailure={setSessionFailure} />
                  </ul>
                </div>
              )}
            </li>
          );
        })}
      </ul>
      {success && <SuccessDialog message={success} onDone={done} />}
    </>
  );
}
