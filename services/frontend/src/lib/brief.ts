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
  timeout: "יצירת התקציר נמשכה זמן רב מדי. ייתכן שהתקציר עדיין נוצר: רעננו את הדף בעוד רגע.",
  patientMissing: "המטופל/ת לא נמצא/ה",
} as const;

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
