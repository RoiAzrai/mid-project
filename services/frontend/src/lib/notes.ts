// The patient's summaries: what is listed, and the text file a summary downloads as.
// Note text is clinical: it is never logged and never put in a URL.
import type { PatientNote } from "./api/schemas";

export type Summary = { title: string; fileName: string; text: string; homework: string | null };

/**
 * This patient's written notes and recording summaries, newest first. The service already sends
 * published ones only, and publishes a note or summary only once it is approved; the checks here are
 * a second line of defence. No id is passed on to the browser.
 */
export function patientSummaries(notes: PatientNote[], patientId: string, timeZone: string): Summary[] {
  const dayOf = (iso: string) => new Date(iso).toLocaleDateString("en-CA", { timeZone }); // YYYY-MM-DD
  const longDate = new Intl.DateTimeFormat("he-IL", { timeZone, day: "numeric", month: "long", year: "numeric" });
  const mine = notes
    .filter((note) => note.patient_id === patientId && (note.type === "written" || (note.type === "audio" && Boolean(note.text))))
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
      title: `סיכום מתאריך ${longDate.format(new Date(note.created_at))}${shared ? ` (${number})` : ""}`,
      fileName: `therabrief-summary-${day}${shared ? `-${number}` : ""}.txt`,
      text: note.text ?? "",
      homework: note.homework?.trim() ? note.homework : null,
    };
  });
}

const RLM = "\u200F";

/**
 * UTF-8 with a BOM and CRLF line endings, so Hebrew opens correctly in Windows Notepad. Every
 * non-empty line starts and ends with an invisible right-to-left mark: the first sets the line's
 * direction in editors that detect it, the last keeps a trailing "(3)" or ":" on the Hebrew side
 * in editors that show the line left-to-right (Notepad's default).
 */
export function summaryFile({ title, text, homework }: Summary): string {
  const parts = [title, text, ...(homework ? [`משימות לבית:\n${homework}`] : [])];
  const lines = `${parts.join("\n\n")}\n`.split(/\r\n?|\n/).map((line) => (line ? `${RLM}${line}${RLM}` : line));
  return `\uFEFF${lines.join("\r\n")}`;
}

/** Browser only. A blob URL: the text itself is never part of a URL. */
export function saveTextFile(fileName: string, content: string): void {
  const url = URL.createObjectURL(new Blob([content], { type: "text/plain;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  link.click();
  URL.revokeObjectURL(url);
}
