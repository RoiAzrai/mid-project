// The therapist's patient screens: fixed Hebrew messages, id checks and what a note row shows.
// A message never holds a response body, an id or note text.
import type { ApiErrorKind } from "./api/client";
import type { Note } from "./api/schemas";
import { messageFor } from "./messages.he";

export const THERAPIST_MESSAGES = {
  patientMissing: "המטופל/ת לא נמצא/ה",
  noteMissing: "הסיכום לא נמצא. הנתונים עודכנו.",
  meetingInvalid: "הפגישה שנבחרה לא זוהתה. הסיכום לא נשמר.",
  /** Every summary belongs to one meeting: the form is not sent without one. */
  meetingMissing: "יש לבחור את הפגישה שהסיכום שייך אליה.",
  /** The new-summary page of a patient with no meeting that already started: nothing can be saved. */
  noMeetings: "עדיין אין פגישה שהתקיימה עם המטופל/ת. סיכום נכתב לפגישה אחת שכבר התקיימה, ולכן אי אפשר לשמור סיכום כרגע.",
  /** Every meeting that started already has a summary or a recording being processed: nothing is left to pick. */
  noMeetingsLeft: "לכל הפגישות שהתקיימו כבר יש סיכום, או שההקלטה שלהן בעיבוד. אפשר לערוך סיכום קיים בדף המטופל/ת.",
  /** ?appointment names a meeting that already has a summary. One summary per meeting (decision 50); checked on this page only. */
  meetingHasSummary: "לפגישה הזו כבר יש סיכום, ולכן לא ניתן להוסיף לה סיכום נוסף.",
  /** ?appointment names a meeting whose recording is being processed. */
  meetingProcessing: "ההקלטה של הפגישה הזו בעיבוד, ולכן אי אפשר להוסיף לה סיכום עכשיו. כשהעיבוד יסתיים הסיכום יופיע בדף המטופל/ת.",
  /** The meetings could not be read, so none can be picked. */
  meetingsFailed: "לא הצלחנו לטעון את הפגישות, ולכן אי אפשר לבחור פגישה לסיכום. נסו שוב בעוד רגע.",
  cannotShare: "לא ניתן לשתף סיכום מסוג זה",
  emptyText: "יש למלא את תוכן הסיכום",
  generic: "אירעה שגיאה. נסו שוב.",
} as const;

/** Shown after an action succeeded. Fixed texts: never any note text. */
export const THERAPIST_SUCCESS = {
  saved: "הסיכום נשמר בהצלחה",
  /** An edit of a note the patient can already see. */
  savedShared: "הסיכום נשמר. המטופל/ת יראה את הטקסט החדש.",
  shared: "הסיכום שותף עם המטופל/ת",
  unshared: "השיתוף בוטל",
  deleted: "הסיכום נמחק",
} as const;

/** Edit and delete. A 409 is a note still being processed, or one whose state changed meanwhile. */
export const NOTE_CHANGE_MESSAGES = {
  busy: "לא ניתן לשנות את הסיכום כרגע: הוא עדיין מעובד, או שמצבו השתנה. הנתונים עודכנו.",
  invalid: "הסיכום לא נשמר: בדקו את התוכן ואת אורכו.",
} as const;

/** The dialog that asks before a delete. Permanent, and says what goes with the note. */
export const NOTE_DELETE_TEXT = {
  title: "למחוק את הסיכום?",
  body: "המחיקה סופית ואי אפשר לבטל אותה. אחרי המחיקה הסיכום לא יוצג למטופל/ת. אם תקציר שמור מבוסס על הסיכום הזה, התקציר יימחק.",
  confirm: "מחיקה",
} as const;

export const NOTE_EDIT_TEXT = {
  sharedNotice: "הסיכום משותף עם המטופל/ת. אחרי השמירה המטופל/ת יראה את הטקסט החדש.",
  save: "שמירת השינויים",
  cancel: "ביטול",
} as const;

/** A note's change (delete or edit) failed: a fixed message, never a response body or note text. */
export function noteChangeErrorMessage(kind: ApiErrorKind): string {
  return messageFor(kind, {
    forbidden: THERAPIST_MESSAGES.patientMissing,
    "not-found": THERAPIST_MESSAGES.noteMissing,
    conflict: NOTE_CHANGE_MESSAGES.busy,
    "invalid-input": NOTE_CHANGE_MESSAGES.invalid,
    failed: THERAPIST_MESSAGES.generic,
    timeout: THERAPIST_MESSAGES.generic,
    unavailable: THERAPIST_MESSAGES.generic,
    "bad-response": THERAPIST_MESSAGES.generic,
  });
}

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

export const AVAILABILITY_MESSAGES = {
  forbidden: "אין לך הרשאה לפעולה הזו.",
  slotMissing: "השעה לא נמצאה. הנתונים עודכנו.",
  conflict:
    "לא ניתן לבצע את הפעולה: ייתכן שהשעה חופפת לשעה אחרת, גם כזו שאינה מופיעה בטבלה, או שמצבה השתנה בינתיים. הנתונים עודכנו.",
  refused: "לא ניתן לבצע את הפעולה על השעה הזו. ייתכן שהיא כבר עברה.",
  generic: THERAPIST_MESSAGES.generic,
} as const;

/** The status line of the availability editor after a write succeeded. */
export const AVAILABILITY_SUCCESS = {
  open: "השעה נפתחה",
  hide: "השעה הוסתרה",
  publish: "השעה פורסמה",
  cancel: "השעה בוטלה",
} as const;

export function availabilityErrorMessage(kind: ApiErrorKind): string {
  return messageFor(kind, {
    forbidden: AVAILABILITY_MESSAGES.forbidden,
    "not-found": AVAILABILITY_MESSAGES.slotMissing,
    conflict: AVAILABILITY_MESSAGES.conflict,
    "invalid-input": AVAILABILITY_MESSAGES.refused,
    failed: AVAILABILITY_MESSAGES.generic,
    timeout: AVAILABILITY_MESSAGES.generic,
    unavailable: AVAILABILITY_MESSAGES.generic,
    "bad-response": AVAILABILITY_MESSAGES.generic,
  });
}

// Checked before an id becomes part of a service path.
// A slot's id is its UTC start time (appointments-service slots.py). Same strings as records-service's
// check_slot_id (notes.py): a real date and time (no rollover, so no 30 February or 24:00) and a year from 1.
export const isSlotId = (value: unknown): value is string => {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(value) || value.startsWith("0000")) return false;
  const time = Date.parse(value);
  return !Number.isNaN(time) && new Date(time).toISOString() === value.replace("Z", ".000Z");
};
export const isPatientId = (value: unknown): value is string => typeof value === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(value);
export const isNoteId = (value: unknown): value is string => typeof value === "string" && /^\d{8}T\d{12}Z-[0-9a-f]{16}$/.test(value);

/** The service's limit on the text and on the homework (records-service notes.py). */
export const MAX_NOTE_LENGTH = 20_000;

const TYPE_TEXT: Record<Note["type"], string> = { written: "כתוב", pdf: "PDF", audio: "הקלטה" };
// Written notes and PDFs only: a recording has its own section and words (lib/recordings.ts).
const STATUS_TEXT: Partial<Record<Note["status"], string>> = { uploaded: "הועלה", draft: "טיוטה", approved: "מאושר" };

/** Statuses in which a note is still being handled: it can be neither changed nor deleted. */
export const IN_FLIGHT: Note["status"][] = ["uploaded", "transcribing", "summarizing"];

/** What the browser gets of a note: no file key. */
export type NoteView = {
  noteId: string;
  /** The meeting (slot id) the note is linked to; null for a note or a PDF saved before summaries were linked. */
  appointmentId: string | null;
  title: string;
  /** The title without its time, and the time, so the screen can show the time left to right. */
  day: string;
  time: string;
  kind: string;
  written: boolean;
  published: boolean;
  /** Saved from a brief: labelled, and never a source of a later brief. */
  fromBrief: boolean;
  /** An approved written note: the summary can be saved as a PDF. */
  printable: boolean;
  /** A written note that is not being processed: the therapist may change its text and homework. */
  editable: boolean;
  /** Not being processed: the therapist may delete it. */
  removable: boolean;
  text: string | null;
  homework: string | null;
};

/** This patient's written notes and PDFs, newest first. A note has no title and no session date: only created_at. */
export function noteViews(notes: Note[], patientId: string, timeZone: string): NoteView[] {
  const date = new Intl.DateTimeFormat("he-IL", { timeZone, day: "numeric", month: "long", year: "numeric" });
  const time = new Intl.DateTimeFormat("he-IL", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  return notes
    .filter((note) => note.patient_id === patientId && note.type !== "audio")
    // The note id starts with the creation time, so it orders two notes of the same instant.
    .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at) || b.note_id.localeCompare(a.note_id))
    .map((note) => {
      const created = new Date(note.created_at);
      const day = `סיכום מתאריך ${date.format(created)}`;
      const clock = time.format(created);
      return {
        noteId: note.note_id,
        appointmentId: note.appointment_id,
        title: `${day}, ${clock}`,
        day,
        time: clock,
        kind: `${TYPE_TEXT[note.type]} · ${STATUS_TEXT[note.status]}`,
        written: note.type === "written",
        published: note.published,
        fromBrief: note.from_brief,
        printable: note.type === "written" && note.status === "approved",
        editable: note.type === "written" && !IN_FLIGHT.includes(note.status),
        removable: !IN_FLIGHT.includes(note.status),
        text: note.text,
        homework: note.homework?.trim() ? note.homework : null,
      };
    });
}
