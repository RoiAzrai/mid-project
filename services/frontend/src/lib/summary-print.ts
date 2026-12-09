// The approved summary as the printed PDF shows it. Only what the note holds: nothing is added.
// Patient text: never logged, never put in a URL or the document title.
import type { Note } from "./api/schemas";

export type SummaryPrint = {
  /** The browser's default file name when saving as PDF. No patient name. */
  title: string;
  patientName: string;
  therapistName: string;
  /** A linked recording is dated by its appointment; anything else by when the summary was written. */
  dateLabel: string;
  date: string;
  /** Only for an appointment-linked summary. */
  time: string | null;
  paragraphs: string[];
  tasks: string[];
};

const lines = (text: string | null): string[] =>
  (text ?? "")
    .split(/\r\n?|\n/)
    .map((line) => line.trim())
    .filter(Boolean);

export function summaryPrint(
  note: Note,
  { patientName, therapistName, timeZone }: { patientName: string; therapistName: string; timeZone: string },
): SummaryPrint {
  // The slot id is the appointment's start in UTC (appointments-service).
  const linked = note.appointment_id !== null;
  const when = new Date(linked ? note.appointment_id! : note.created_at);
  const day = when.toLocaleDateString("en-CA", { timeZone }); // YYYY-MM-DD
  return {
    title: `TheraBrief-summary-${day}`,
    patientName,
    therapistName,
    dateLabel: linked ? "תאריך הפגישה" : "תאריך הסיכום",
    date: new Intl.DateTimeFormat("he-IL", { timeZone, day: "numeric", month: "long", year: "numeric" }).format(when),
    time: linked ? new Intl.DateTimeFormat("he-IL", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(when) : null,
    paragraphs: lines(note.text),
    tasks: lines(note.homework),
  };
}
