// Session recordings on the therapist's patient page: what is accepted, what each status says and
// which recording an appointment shows. Used in the browser too: no server import, no file key.
import type { ApiErrorKind } from "./api/client";
import type { AppointmentConsent, Consents, Note, Slot } from "./api/schemas";
import { messageFor } from "./messages.he";
import { IN_FLIGHT } from "./therapist-text";

// By extension, because phones sometimes send no file type (docs/m7-plan.md). records-service
// accepts exactly these types.
const AUDIO_TYPES: Record<string, string> = {
  mp3: "audio/mpeg",
  m4a: "audio/mp4",
  wav: "audio/wav",
  webm: "audio/webm",
  ogg: "audio/ogg",
  amr: "audio/amr",
};

export const AUDIO_ACCEPT = Object.keys(AUDIO_TYPES)
  .map((extension) => `.${extension}`)
  .join(",");

export function audioContentType(fileName: string): string | null {
  const dot = fileName.lastIndexOf(".");
  const extension = fileName.slice(dot + 1).toLowerCase();
  return dot >= 0 && Object.hasOwn(AUDIO_TYPES, extension) ? AUDIO_TYPES[extension] : null;
}

export const isAudioContentType = (value: unknown): value is string =>
  typeof value === "string" && Object.values(AUDIO_TYPES).includes(value);

type Status = Note["status"];
type Tone = "neutral" | "success" | "warning" | "danger";

const STATUS: Record<Status, { text: string; tone: Tone }> = {
  uploaded: { text: "ההעלאה לא הושלמה", tone: "warning" },
  transcribing: { text: "בתמלול", tone: "neutral" },
  summarizing: { text: "בסיכום", tone: "neutral" },
  draft: { text: "מוכן לעיון", tone: "success" }, // M7 decision: the API says draft
  approved: { text: "מאושר", tone: "success" },
  failed: { text: "העיבוד נכשל", tone: "danger" },
  withdrawn: { text: "בוטל", tone: "warning" },
};

export const statusBadge = (status: Status) => STATUS[status];

export const isProcessing = (status: Status) => status === "transcribing" || status === "summarizing";

export type ConsentState = "none" | "therapist" | "patient" | "both";

/** Which sides agreed to recording the appointment. The therapist is the viewer: "הסכמת המטפל/ת" is theirs. */
export const consentState = ({ patient, therapist }: AppointmentConsent): ConsentState =>
  patient && therapist ? "both" : therapist ? "therapist" : patient ? "patient" : "none";

export const CONSENT_LABEL: Record<ConsentState, string> = {
  none: "אין הסכמה להקלטה",
  therapist: "הסכמת המטפל/ת בלבד",
  patient: "הסכמת המטופל/ת בלבד",
  both: "הסכמה משני הצדדים",
};

export const RECORDING_LABEL = { yes: "יש הקלטה", no: "אין הקלטה" } as const;

export const appointmentsLabel = (count: number) => (count === 1 ? "פגישה אחת" : `${count} פגישות`);

const ERROR_TEXT: Record<NonNullable<Note["error_code"]>, string> = {
  transcribe_failed: "התמלול נכשל.",
  transcribe_timeout: "התמלול נמשך זמן רב מדי והופסק.",
  no_speech: "לא זוהה דיבור בהקלטה.",
  summary_failed: "יצירת הסיכום נכשלה.",
  summary_invalid: "הסיכום שהתקבל לא היה תקין.",
};

export const recordingErrorText = (code: Note["error_code"]) => (code ? ERROR_TEXT[code] : "העיבוד נכשל.");

export const RECORDING_MESSAGES = {
  noFile: "יש לבחור קובץ הקלטה.",
  badType: "אפשר להעלות רק קובצי mp3, m4a, wav, webm, ogg או amr.",
  emptyFile: "הקובץ ריק.",
  tooLarge: "הקובץ גדול מדי.",
  uploadFailed: "ההעלאה נכשלה. אפשר לנסות שוב בעוד כמה דקות.",
  needsConsent: "נדרשת הסכמה להקלטה משני הצדדים.",
  playback: "לא ניתן לנגן את ההקלטה. ייתכן שהקישור פג, או שהדפדפן אינו תומך בסוג הקובץ.",
  withdrawn: "ההעלאה בוטלה כי ההסכמה להקלטה בוטלה.",
  filesDeleted: "ההקלטה והתמליל נמחקו.",
} as const;

export const CONSENT_NOT_SAVED = "ההסכמה לא נשמרה. נסו שוב.";
export const CONSENT_SAVED = { given: "ההסכמה להקלטה נשמרה", withdrawn: "ההסכמה להקלטה בוטלה" } as const;
export const CONSENT_NOTICE =
  "ההסכמה היא לפגישה זו בלבד. אפשר לבטל אותה עד שההקלטה מועלית. אחרי ההעלאה לא ניתן לבטל את ההסכמה. רק המטפל/ת יכול/ה למחוק את ההקלטה, התמלול או הסיכום דרך האפליקציה.";
export const NO_CONSENT: AppointmentConsent = { patient: false, therapist: false, locked: false };

export const consentErrorMessage = (kind: ApiErrorKind) =>
  kind === "conflict" ? "ההסכמה לא שונתה: ההקלטה כבר הועלתה, או שהמצב השתנה." : CONSENT_NOT_SAVED;

export const RECORDING_SUCCESS = {
  uploaded: "הועלה בהצלחה",
  processing: "ההקלטה נשלחה לעיבוד",
  approved: "הסיכום אושר",
} as const;

export type RecordingStep = "upload" | "finish" | "approve" | "transcript" | "audio";

// A 409 means something else on each step.
const CONFLICT: Record<RecordingStep, string> = {
  upload: "לא ניתן להעלות: חסרה הסכמה של אחד הצדדים לפגישה זו, או שלפגישה כבר יש הקלטה.",
  finish: "לא ניתן להתחיל בעיבוד: הקובץ לא הועלה, חסרה הסכמה, או שמצב ההקלטה השתנה.",
  approve: "לא ניתן לאשר: הסיכום אינו מוכן, או שמצבו השתנה.",
  transcript: "אין תמליל זמין להקלטה הזו.",
  audio: "ההקלטה אינה זמינה.",
};

/** A fixed Hebrew message: never a response body, an id or clinical text. */
export function recordingMessage(step: RecordingStep, kind: ApiErrorKind): string {
  const generic = messageFor(undefined);
  return messageFor(kind, {
    forbidden: "המטופל/ת לא נמצא/ה",
    "not-found": "ההקלטה לא נמצאה. הנתונים עודכנו.",
    conflict: CONFLICT[step],
    "invalid-input": generic,
    failed: generic,
    timeout: generic,
    unavailable: generic,
    "bad-response": generic,
  });
}

export type RecordingView = {
  noteId: string;
  status: Status;
  errorCode: Note["error_code"];
  published: boolean;
  text: string | null;
  homework: string | null;
  hasAudio: boolean;
  hasTranscript: boolean;
  filesDeleted: boolean;
  /** Not being processed: the therapist may delete the recording and its summary. */
  removable: boolean;
};

export type SessionView = {
  key: string;
  appointmentId: string | null;
  day: string;
  time: string;
  recording: RecordingView | null;
  canUpload: boolean;
  consent: AppointmentConsent;
};

// No new recording for the appointment while one is in another status (records-service has_recording).
// An `uploaded` one stops blocking once its form expired with no file; the service decides.
const REPLACEABLE: Status[] = ["uploaded", "failed", "withdrawn"];

function recordingView(note: Note): RecordingView {
  const filesDeleted = note.files_deleted_at !== null;
  const { status } = note;
  const hasFiles = !filesDeleted && status !== "uploaded" && status !== "withdrawn";
  return {
    noteId: note.note_id,
    status,
    errorCode: note.error_code,
    published: note.published,
    text: note.text,
    homework: note.homework?.trim() ? note.homework : null,
    hasAudio: hasFiles,
    hasTranscript: hasFiles && status !== "transcribing" && (status !== "failed" || note.failed_stage === "summary"),
    filesDeleted,
    removable: !IN_FLIGHT.includes(status),
  };
}

type Input = { slots: Slot[]; notes: Note[]; consents: Consents; patientId: string; timeZone: string };

/**
 * One row per booked appointment of this patient, past and upcoming, plus one for any recording whose
 * appointment is not among them (so it stays reachable when appointments are unavailable). Newest first.
 */
export function sessionViews({ slots, notes, consents, patientId, timeZone }: Input): SessionView[] {
  const date = new Intl.DateTimeFormat("he-IL", { timeZone, day: "numeric", month: "long", year: "numeric" });
  const clock = new Intl.DateTimeFormat("he-IL", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });

  const recordings = notes
    .filter((note) => note.patient_id === patientId && note.type === "audio")
    // Newest first: the note id starts with the creation time.
    .sort((a, b) => b.note_id.localeCompare(a.note_id));

  const own = slots.filter((slot) => slot.patient_id === patientId && slot.status === "booked");
  const booked = new Set(own.map((slot) => slot.slot_id));

  const byKey = new Map<string, Note[]>();
  for (const id of booked) byKey.set(id, []);
  for (const note of recordings) {
    const key = note.appointment_id ?? note.note_id;
    byKey.set(key, [...(byKey.get(key) ?? []), note]);
  }

  return [...byKey]
    .map(([key, attempts]) => {
      const note = attempts.find((item) => !REPLACEABLE.includes(item.status)) ?? attempts[0];
      const appointmentId = booked.has(key) ? key : (note?.appointment_id ?? null);
      const start = new Date(appointmentId ?? note.created_at);
      return {
        key,
        appointmentId,
        day: `פגישה מתאריך ${date.format(start)}`,
        time: clock.format(start),
        recording: note ? recordingView(note) : null,
        canUpload: booked.has(key) && (!note || REPLACEABLE.includes(note.status)),
        consent: (appointmentId && consents[appointmentId]) || NO_CONSENT,
        start: start.getTime(),
      };
    })
    .sort((a, b) => b.start - a.start)
    .map(({ start: _, ...view }) => view);
}
