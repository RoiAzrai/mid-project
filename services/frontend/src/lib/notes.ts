// The patient's summaries: what is listed, and which of them can be printed.
// Note text is clinical: it is never logged and never put in a URL. A note's id is only the link target.
import type { PatientNote } from "./api/schemas";

/** `ai`: the text was written by the model from a recording. */
export type Summary = { noteId: string; title: string; text: string; homework: string | null; ai?: true };

/** A note the patient sees in the list: their own, a written note or a recording summary with text. */
export function isListed(note: PatientNote, patientId: string): boolean {
  return note.patient_id === patientId && (note.type === "written" || (note.type === "audio" && Boolean(note.text)));
}

/**
 * This patient's written notes and recording summaries, newest first. The service already sends
 * published ones only, and publishes a note or summary only once it is approved; the checks here are
 * a second line of defence.
 */
export function patientSummaries(notes: PatientNote[], patientId: string, timeZone: string): Summary[] {
  const dayOf = (iso: string) => new Date(iso).toLocaleDateString("en-CA", { timeZone }); // YYYY-MM-DD
  const longDate = new Intl.DateTimeFormat("he-IL", { timeZone, day: "numeric", month: "long", year: "numeric" });
  const mine = notes
    .filter((note) => isListed(note, patientId))
    // The note id starts with the creation time, so it orders two notes of the same instant.
    .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at) || b.note_id.localeCompare(a.note_id));

  const perDay = new Map<string, number>();
  for (const note of mine) perDay.set(dayOf(note.created_at), (perDay.get(dayOf(note.created_at)) ?? 0) + 1);
  const left = new Map(perDay);

  return mine.map((note) => {
    const day = dayOf(note.created_at);
    // 1 is the earliest of the day, so a note keeps its number when a later one is added.
    const number = left.get(day)!;
    left.set(day, number - 1);
    const shared = perDay.get(day)! > 1;
    return {
      noteId: note.note_id,
      title: `סיכום מתאריך ${longDate.format(new Date(note.created_at))}${shared ? ` (${number})` : ""}`,
      text: note.text ?? "",
      homework: note.homework?.trim() ? note.homework : null,
      ...(note.type === "audio" && { ai: true as const }),
    };
  });
}
