// The clinic's medical sources (the handbook the assistant and the brief rely on). Pure functions and
// fixed Hebrew messages: nothing here is a service body, and nothing here holds a document's text.
import type { ApiErrorKind } from "./api/client";
import { messageFor } from "./messages.he";

/** What the file picker offers. The service checks the same extensions again. */
export const SOURCE_ACCEPT = ".md,.txt,.pdf";

/** The service's limit per .md or .txt file (HANDBOOK_MAX_FILE_BYTES, 200 KB). A bigger file is refused by S3 and by the service. */
export const SOURCE_MAX_BYTES = 200 * 1024;

/** The service's limit per .pdf file (CLINIC_PDF_MAX_BYTES, 5 MB). */
export const SOURCE_PDF_MAX_BYTES = 5 * 1024 * 1024;

const isPdfName = (name: string): boolean => name.toLowerCase().endsWith(".pdf");

/** The size limit for a file, by its type. */
export const sourceMaxBytes = (name: string): number => (isPdfName(name) ? SOURCE_PDF_MAX_BYTES : SOURCE_MAX_BYTES);

const NAME_MAX = 96;
const TITLE_MAX = 200;
/** The version is not shown or asked for (owner decision 11-12-2026); every upload sends this default. */
export const DEFAULT_SOURCE_VERSION = "1.0";
const VERSION_MAX = 20;
const NAME_FORBIDDEN = /[/\\\u0000-\u001f]/;
const SOURCE_ID = /^[A-Za-z0-9._-]{1,100}$/;

export const SOURCE_TEXT = {
  heading: "ניהול מקורות רפואיים",
  helper: "אלה המקורות שהעוזר האישי וההכנה לפגישה נשענים עליהם: עקרונות הטיפול וספרי מקצוע.",
  warning: "אין להעלות מידע על מטופלים",
  empty: "עדיין אין מקורות במאגר. העלו קובץ .md, .txt או .pdf כדי שהעוזר יוכל להשתמש בו.",
  upload: "העלאה למאגר",
  uploading: "מעלה ומעדכן את מאגר המקורות…",
  file: "קובץ (.md, .txt או .pdf)",
  title: "כותרת",
  saved: "המסמך נוסף למאגר. העוזר וההכנה לפגישה ישתמשו בו מעכשיו.",
  deleted: "המסמך הוסר. העוזר וההכנה לפגישה לא ישתמשו בו עוד. סיכומים שנשמרו יישארו עם ההפניות שלהם.",
  byYou: "את/ה",
  byFirstLoad: "טעינה ראשונית",
  byOther: "מטפל/ת אחר/ת",
  inIndex: "במאגר",
} as const;

export const SOURCE_MESSAGES = {
  noFile: "יש לבחור קובץ.",
  badType: "אפשר להעלות קבצי .md, .txt או .pdf בלבד.",
  badName: "שם הקובץ חייב להסתיים ב-.md, ב-.txt או ב-.pdf, בלי / או \\ בשם, ועד 96 תווים.",
  emptyFile: "הקובץ ריק.",
  tooLarge: "הקובץ גדול מדי. המקסימום 200 KB.",
  tooLargePdf: "הקובץ גדול מדי. המקסימום 5 MB.",
  noTitle: "יש להזין כותרת למסמך.",
  longTitle: "הכותרת ארוכה מדי (עד 200 תווים).",
  badVersion: "יש להזין גרסה (עד 20 תווים).",
  nameTaken: "כבר יש מסמך בשם הזה. שנו את שם הקובץ ונסו שוב.",
  uploadNotDone: "ההעלאה לא הושלמה. העלו את הקובץ שוב.",
  lastFile: "אי אפשר למחוק את המסמך האחרון. צריך להשאיר במאגר מסמך אחד לפחות.",
  indexUnavailable: "לא הצלחנו לעדכן את מאגר המקורות כרגע. נסו שוב מאוחר יותר.",
  uploadFailed: "ההעלאה נכשלה. נסו שוב.",
  gone: "המסמך כבר לא במאגר. רעננו את הדף.",
  popupBlocked: "הדפדפן חסם את החלון. אפשרו חלונות קופצים ונסו שוב.",
  refused: "המסמך לא נשמר: התוכן שלו לא תקין.",
  noSection:
    "המסמך לא נשמר כי אין בו אף סעיף. כל סעיף צריך להתחיל בשורה שמתחילה ב-## ואחריה שם הסעיף. הדוגמה מתחת לטופס מראה איך.",
} as const;

/** The hint under the upload form: how a file must be built, with a two-line example. */
export const SOURCE_HINT = {
  summary: "איך בנוי מסמך?",
  rule: "המסמך חייב להכיל לפחות סעיף אחד. כל סעיף מתחיל בשורה שמתחילה ב-## ואחריה שם הסעיף, והתוכן בשורות שמתחת לה.",
  example: ["## שם הסעיף הראשון", "התוכן של הסעיף הראשון."],
} as const;

/** The service's 422 text for a file without a section (ai-service handbook_loader.py, copied by records-service). */
const SERVER_NO_SECTION = 'המסמך חייב להכיל לפחות סעיף אחד. כל סעיף מתחיל בשורה שמתחילה ב-"## " ואחריה שם הסעיף.';

/** The 422 messages the services send for a rule (copied from records-service clinic_messages.py and
 *  ai-service handbook_loader.py; tests/test_clinic_messages.py on the records side checks the copies). */
const SERVER_REFUSALS: readonly string[] = [
  "אין מסמכים בנוהלי המרפאה.",
  "יש יותר מסמכים ממה שמותר.",
  "יש יותר סעיפים ממה שמותר בכל הנוהלים יחד.",
  "המסמך גדול מדי.",
  "הכותרת של המסמך לא תקינה: נדרשים מזהה, כותרת וגרסה.",
  "מסמך בלי כותרת חייב לכלול שם, כותרת וגרסה.",
  SERVER_NO_SECTION,
  "יש טקסט לפני הסעיף הראשון. כל התוכן צריך להיות בתוך סעיף.",
  "יש סעיף בלי שם או בלי תוכן.",
  "סעיף ארוך מדי. אפשר לפצל אותו לכמה סעיפים.",
  "שם הסעיף ארוך מדי.",
  "שני מסמכים נושאים את אותו מזהה.",
  "הבקשה לא תקינה.",
  "יש כבר מספר המסמכים המרבי. מחקו מסמך לפני שמעלים מסמך חדש.",
  "הקובץ אינו טקסט בקידוד UTF-8.",
  "לא נמצא מסמך כזה.",
  "הקובץ אינו PDF תקין.",
  "לא ניתן לקרוא טקסט מהקובץ. ייתכן שהוא סריקה (תמונה). יש להעלות PDF עם טקסט שאפשר לסמן.",
];

/** The two server messages whose number depends on the settings: the PDF size, and the page count. */
const SERVER_PATTERNS: readonly RegExp[] = [
  /^הקובץ גדול מדי\. המקסימום \d+(\.\d+)? MB\.$/,
  /^המסמך ארוך מדי: מותר עד \d+ עמודים\.$/,
];

/** The size-limit message for a file, by its type. */
export const sourceTooLarge = (name: string): string =>
  isPdfName(name) ? SOURCE_MESSAGES.tooLargePdf : SOURCE_MESSAGES.tooLarge;

export type ContentType = "text/markdown" | "text/plain" | "application/pdf";

/** The content type for a file name, or null when the extension is not one of the three. */
export function contentTypeFor(name: string): ContentType | null {
  const lower = name.toLowerCase();
  if (lower.endsWith(".md")) return "text/markdown";
  if (lower.endsWith(".txt")) return "text/plain";
  if (lower.endsWith(".pdf")) return "application/pdf";
  return null;
}

/** The first problem with a new file, as a message for the form, or null when it can be sent. */
export function newSourceProblem(input: { name: string; title: string; version: string; size: number }): string | null {
  if (input.name === "") return SOURCE_MESSAGES.noFile;
  if (contentTypeFor(input.name) === null) return SOURCE_MESSAGES.badType;
  if (input.name.length > NAME_MAX || NAME_FORBIDDEN.test(input.name)) return SOURCE_MESSAGES.badName;
  if (input.size === 0) return SOURCE_MESSAGES.emptyFile;
  if (input.size > sourceMaxBytes(input.name)) return sourceTooLarge(input.name);
  const title = input.title.trim();
  if (title === "") return SOURCE_MESSAGES.noTitle;
  if (title.length > TITLE_MAX) return SOURCE_MESSAGES.longTitle;
  const version = input.version.trim();
  if (version === "" || version.length > VERSION_MAX) return SOURCE_MESSAGES.badVersion;
  return null;
}

/** A source id from the page, checked before it goes into a service path. */
export const isSourceId = (value: unknown): value is string => typeof value === "string" && SOURCE_ID.test(value);

/** The steps a therapist takes on the screen; the messages differ by step. */
export type SourceStep = "create" | "finish" | "delete" | "download";

/** The service's own 422 message when the browser knows it, else the generic refusal. */
export function serverRefusal(detail: string | undefined): string {
  if (detail === SERVER_NO_SECTION) return SOURCE_MESSAGES.noSection;
  const known = detail !== undefined && (SERVER_REFUSALS.includes(detail) || SERVER_PATTERNS.some((p) => p.test(detail)));
  return known ? detail : SOURCE_MESSAGES.refused;
}

/** The message for a failed call, by what failed and which step. Never a body. */
export function sourceErrorText(step: SourceStep, kind: ApiErrorKind, detail?: string): string {
  if (kind === "invalid-input") return serverRefusal(detail);
  if (kind === "conflict") return step === "create" ? SOURCE_MESSAGES.nameTaken : step === "finish" ? SOURCE_MESSAGES.uploadNotDone : SOURCE_MESSAGES.lastFile;
  if (kind === "not-found") return SOURCE_MESSAGES.gone;
  // A 502 from the service arrives as "failed": on these steps it means the index did not change.
  if (step === "finish" || step === "delete") {
    return kind === "forbidden" ? messageFor(kind) : SOURCE_MESSAGES.indexUnavailable;
  }
  return messageFor(kind);
}

/** "2 KB", for the table. Sizes of handbook files are small, so one step is enough. */
export function formatSize(bytes: number): string {
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

/** Who uploaded a file: the therapist on the screen, the first load from the repo seed, or someone else. */
export function uploadedByText(uploadedBy: string, therapistId: string): string {
  if (uploadedBy === therapistId) return SOURCE_TEXT.byYou;
  if (uploadedBy === "seed") return SOURCE_TEXT.byFirstLoad;
  return SOURCE_TEXT.byOther;
}

/** The upload time in the clinic's time zone, for the table. */
export function uploadedAtText(iso: string, timeZone: string): string {
  return new Intl.DateTimeFormat("he-IL", { timeZone, dateStyle: "short", timeStyle: "short" }).format(new Date(iso));
}

/** A row of the table, prepared on the server: the screen shows these values and nothing else. */
export type SourceRow = {
  id: string;
  name: string;
  title: string;
  version: string;
  sizeText: string;
  uploadedText: string;
  byText: string;
};

export function sourceRow(
  file: { id: string; name: string; title: string; version: string; size: number; uploaded_at: string; uploaded_by: string },
  therapistId: string,
  timeZone: string,
): SourceRow {
  return {
    id: file.id,
    name: file.name,
    title: file.title,
    version: file.version,
    sizeText: formatSize(file.size),
    uploadedText: uploadedAtText(file.uploaded_at, timeZone),
    byText: uploadedByText(file.uploaded_by, therapistId),
  };
}
