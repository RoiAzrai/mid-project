// The therapist's patient screens: fixed Hebrew messages, id checks and what a note row shows.
// A message never holds a response body, an id or note text.
import type { ApiErrorKind } from "./api/client";
import type { Note } from "./api/schemas";
import { messageFor } from "./messages.he";

export const THERAPIST_MESSAGES = {
  patientMissing: "המטופל/ת לא נמצא/ה",
  noteMissing: "הסיכום לא נמצא. הנתונים עודכנו.",
  cannotShare: "לא ניתן לשתף סיכום מסוג זה",
  emptyText: "יש למלא את תוכן הסיכום",
  generic: "אירעה שגיאה. נסו שוב.",
} as const;

/** Shown after an action succeeded. Fixed texts: never any note text. */
export const THERAPIST_SUCCESS = {
  saved: "הסיכום נשמר בהצלחה",
  shared: "הסיכום שותף עם המטופל/ת",
  unshared: "השיתוף בוטל",
} as const;

/** The records service answers 403 for an unknown patient and for another therapist's patient. */
export function therapistErrorMessage(kind: ApiErrorKind): string {
  return messageFor(kind, {
    forbidden: THERAPIST_MESSAGES.patientMissing,
    "not-found": THERAPIST_MESSAGES.noteMissing,
    conflict: THERAPIST_MESSAGES.cannotShare,
    "invalid-input": THERAPIST_MESSAGES.emptyText,
    failed: THERAPIST_MESSAGES.generic,
    timeout: THERAPIST_MESSAGES.generic,
    unavailable: THERAPIST_MESSAGES.generic,
    "bad-response": THERAPIST_MESSAGES.generic,
  });
}

// Checked before an id becomes part of a service path.
export const isPatientId = (value: unknown): value is string => typeof value === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(value);
export const isNoteId = (value: unknown): value is string => typeof value === "string" && /^\d{8}T\d{12}Z-[0-9a-f]{16}$/.test(value);

/** The service's limit on the text and on the homework (records-service notes.py). */
export const MAX_NOTE_LENGTH = 20_000;

const TYPE_TEXT: Record<Note["type"], string> = { written: "כתוב", pdf: "PDF", audio: "הקלטה" };
const STATUS_TEXT: Record<Note["status"], string> = { uploaded: "הועלה", transcribing: "בתמלול", draft: "טיוטה", approved: "מאושר" };

/** What the browser gets of a note: no file key. */
export type NoteView = {
  noteId: string;
  title: string;
  /** The title without its time, and the time, so the screen can show the time left to right. */
  day: string;
  time: string;
  kind: string;
  written: boolean;
  published: boolean;
  text: string | null;
  homework: string | null;
};

/** This patient's notes, newest first. A note has no title and no session date: only created_at. */
export function noteViews(notes: Note[], patientId: string, timeZone: string): NoteView[] {
  const date = new Intl.DateTimeFormat("he-IL", { timeZone, day: "numeric", month: "long", year: "numeric" });
  const time = new Intl.DateTimeFormat("he-IL", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  return notes
    .filter((note) => note.patient_id === patientId)
    // The note id starts with the creation time, so it orders two notes of the same instant.
    .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at) || b.note_id.localeCompare(a.note_id))
    .map((note) => {
      const created = new Date(note.created_at);
      const day = `סיכום מתאריך ${date.format(created)}`;
      const clock = time.format(created);
      return {
        noteId: note.note_id,
        title: `${day}, ${clock}`,
        day,
        time: clock,
        kind: `${TYPE_TEXT[note.type]} · ${STATUS_TEXT[note.status]}`,
        written: note.type === "written",
        published: note.published,
        text: note.text,
        homework: note.homework?.trim() ? note.homework : null,
      };
    });
}
