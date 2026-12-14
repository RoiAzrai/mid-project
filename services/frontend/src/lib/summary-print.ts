// A summary as the printed PDF shows it. Only what the note holds: nothing is added.
// Patient text: never logged, never put in a URL or the document title.
import { AI_RECORDING_LINE } from "./ai-text";
import type { Note, PatientNote } from "./api/schemas";

/** What the shared print view draws. A row or line with no data is left out, never filled in. */
export type SummaryDocumentData = {
  /** The browser's default file name when saving as PDF. The day only, never a name. */
  title: string;
  /** The status shown in the band, or null when there is none to show. */
  badge: string | null;
  details: { label: string; value: string; ltr?: boolean }[];
  paragraphs: string[];
  tasks: string[];
  signature: string | null;
  /** Says the text was written by the model, and from what. Absent on a text a person wrote. */
  aiLine?: string;
};

/** What a download action returns: the document and its file name, or a fixed Hebrew refusal. */
export type SummaryDownload = { ok: true; doc: SummaryDocumentData; fileName: string } | { ok: false; message: string };

const lines = (text: string | null): string[] =>
  (text ?? "")
    .split(/\r\n?|\n/)
    .map((line) => line.trim())
    .filter(Boolean);

const dayOf = (date: Date, timeZone: string) => date.toLocaleDateString("en-CA", { timeZone }); // YYYY-MM-DD
const longDate = (date: Date, timeZone: string) =>
  new Intl.DateTimeFormat("he-IL", { timeZone, day: "numeric", month: "long", year: "numeric" }).format(date);
const clock = (date: Date, timeZone: string) =>
  new Intl.DateTimeFormat("he-IL", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(date);

/** The therapist's view: the patient, the therapist, the appointment (if linked) and the approved text. */
export function summaryPrint(
  note: Note,
  { patientName, therapistName, timeZone }: { patientName: string; therapistName: string; timeZone: string },
): SummaryDocumentData {
  // The slot id is the appointment's start in UTC (appointments-service).
  const linked = note.appointment_id !== null;
  const when = new Date(linked ? note.appointment_id! : note.created_at);
  return {
    title: `TheraBrief-summary-${dayOf(when, timeZone)}`,
    badge: "מאושר",
    details: [
      { label: "מטופל/ת", value: patientName },
      { label: "מטפל/ת", value: therapistName },
      { label: linked ? "תאריך הפגישה" : "תאריך הסיכום", value: longDate(when, timeZone) },
      ...(linked ? [{ label: "שעת הפגישה", value: clock(when, timeZone), ltr: true }] : []),
    ],
    paragraphs: lines(note.text),
    tasks: lines(note.homework),
    signature: therapistName,
    // A note made with Togepy (from_brief) gets no line: the PDF may be handed to the patient.
    ...(note.type === "audio" ? { aiLine: AI_RECORDING_LINE } : {}),
  };
}

/**
 * The patient's view. Only what the notes page already shows of a published summary (its date, text
 * and homework), plus the therapist's name when the session has it. No patient name and no time.
 */
export function patientSummaryPrint(
  note: PatientNote,
  { therapistName, timeZone }: { therapistName: string | null; timeZone: string },
): SummaryDocumentData {
  const when = new Date(note.created_at);
  return {
    title: `TheraBrief-summary-${dayOf(when, timeZone)}`,
    badge: null,
    details: [
      ...(therapistName ? [{ label: "מטפל/ת", value: therapistName }] : []),
      { label: "תאריך הסיכום", value: longDate(when, timeZone) },
    ],
    paragraphs: lines(note.text),
    tasks: lines(note.homework),
    signature: therapistName,
    ...(note.type === "audio" ? { aiLine: AI_RECORDING_LINE } : {}),
  };
}
