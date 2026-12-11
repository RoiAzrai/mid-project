// The pre-session brief: what the screen shows and its fixed messages. Used in the browser too: no
// server import. The brief is clinical text: never logged, never in a URL or an error.
import type { ApiErrorKind } from "./api/client";
import type { Brief } from "./api/schemas";
import { messageFor } from "./messages.he";

export const SUGGESTION_LABEL = "הצעה מתוך נוהלי המרפאה, לא אבחנה ולא המלצה טיפולית";

export const BRIEF_MESSAGES = {
  none: "עדיין לא נוצר תקציר.",
  notEnough: "אין מספיק מידע ברשומות כדי לכתוב תקציר. התקציר מבוסס על סיכומים כתובים ועל סיכומי הקלטות שאושרו.",
  loadFailed: "לא הצלחנו לטעון את התקציר השמור. נסו שוב בעוד רגע.",
  creating: "יוצר תקציר… זה יכול להימשך עד כמה דקות.",
  failed: "לא ניתן ליצור תקציר כרגע. נסו שוב בעוד רגע.",
  timeout:
    'יצירת התקציר נמשכה זמן רב מדי. ייתכן שהתקציר עדיין נוצר: רעננו את הדף בעוד רגע ובדקו את התאריך ליד "הצג תקציר אחרון".',
  /** After a failed creation, when an older brief is saved. */
  noNew: "לא נוצר תקציר חדש להצגה. אפשר להציג את התקציר הקודם, לפי התאריך שלו.",
  deleted: "התקציר נמחק",
  deleteFailed: "מחיקת התקציר נכשלה. נסו שוב בעוד רגע.",
  /** In the assistant chat, after the brief was saved as a summary. */
  savedInChat: 'הסיכום נשמר בדף המטופל/ת, מסומן "נוצר מתקציר". הוא פרטי עד שתשתפו אותו.',
  nothingToSave: "לא נמצא תקציר שמור לשמירה כסיכום, או שלא ניתן לטעון אותו כרגע.",
  patientMissing: "המטופל/ת לא נמצא/ה",
} as const;

/** The dialog that asks before a brief is deleted. */
export const BRIEF_DELETE_TEXT = {
  title: "למחוק את התקציר?",
  body: "המחיקה סופית ואי אפשר לבטל אותה. סיכומים שנשמרו מהתקציר לא יימחקו.",
  confirm: "מחיקה",
} as const;

/** The summary form of this patient, filled in on the server from the saved brief. */
export const saveBriefHref = (patientId: string) => `/therapist/patients/${patientId}/new?from=brief`;

/** The same text from what the screen holds: the assistant's brief is the one it saved. */
export const briefViewText = (brief: BriefView) => brief.sentences.map((sentence) => sentence.text).join(" ");

/** What the summary form is filled with: the record sentences only, never the clinic suggestions. */
export const briefSummaryText = (brief: Brief) => brief.record_sentences.map((sentence) => sentence.text).join(" ");

/** A fixed Hebrew message for a failed creation. */
export function briefErrorMessage(kind: ApiErrorKind): string {
  const { failed } = BRIEF_MESSAGES;
  return messageFor(kind, {
    forbidden: BRIEF_MESSAGES.patientMissing,
    "not-found": failed,
    conflict: failed,
    "invalid-input": failed,
    failed,
    timeout: BRIEF_MESSAGES.timeout,
    unavailable: failed,
    "bad-response": failed,
  });
}

export type BriefView = {
  /** False for not_enough_information. */
  enough: boolean;
  /** When it was written, as the service gave it: tells one brief from another. */
  generatedAt: string;
  day: string;
  time: string;
  sentences: { text: string; sources: { noteId: string; day: string }[] }[];
  suggestions: { text: string; sources: string[] }[];
};

export const handbookSourceText = (source: Brief["suggestions"][number]["sources"][number]) =>
  `${source.title} · ${source.section} · גרסה ${source.version}`;

export function briefView(brief: Brief, timeZone: string): BriefView {
  const date: Intl.DateTimeFormatOptions = { day: "numeric", month: "long", year: "numeric" };
  const created = new Date(brief.generated_at);
  // note_date is already a local date, so it is formatted as it is.
  const noteDay = new Intl.DateTimeFormat("he-IL", { ...date, timeZone: "UTC" });
  return {
    enough: brief.status === "ok" && brief.record_sentences.length + brief.suggestions.length > 0,
    generatedAt: brief.generated_at,
    day: new Intl.DateTimeFormat("he-IL", { ...date, timeZone }).format(created),
    time: new Intl.DateTimeFormat("he-IL", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(created),
    sentences: brief.record_sentences.map(({ text, sources }) => ({
      text,
      sources: sources.map((source) => ({ noteId: source.note_id, day: noteDay.format(new Date(source.note_date)) })),
    })),
    suggestions: brief.suggestions.map(({ text, sources }) => ({
      text,
      sources: sources.map(handbookSourceText),
    })),
  };
}
