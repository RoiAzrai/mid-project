// The file name of a summary download: therabrief-summary-YYYY-MM-DD.pdf. A day with more than one
// summary gets -2, -3, ... after the earliest, which has no suffix.
// The name holds the date only: never a patient's name.

export type Dated = { id: string; created_at: string };

/** Each id of these items with its file name. The items are the summaries the patient or therapist can download. */
export function summaryFileNames(items: Dated[], timeZone: string): Map<string, string> {
  const dayOf = (iso: string) => new Date(iso).toLocaleDateString("en-CA", { timeZone }); // YYYY-MM-DD
  const newestFirst = [...items].sort(
    (a, b) => Date.parse(b.created_at) - Date.parse(a.created_at) || b.id.localeCompare(a.id),
  );
  const perDay = new Map<string, number>();
  for (const item of newestFirst) perDay.set(dayOf(item.created_at), (perDay.get(dayOf(item.created_at)) ?? 0) + 1);
  const left = new Map(perDay);

  const names = new Map<string, string>();
  for (const item of newestFirst) {
    const day = dayOf(item.created_at);
    const number = left.get(day)!;
    left.set(day, number - 1);
    names.set(item.id, `therabrief-summary-${day}${number > 1 ? `-${number}` : ""}.pdf`);
  }
  return names;
}
