// Past meetings without a summary for the home tasks card. Read on the server; the names go only to the page.
import { listSlots } from "../../lib/api/appointments";
import { ApiError } from "../../lib/api/client";
import { listNotes } from "../../lib/api/records";
import type { Note, Patient } from "../../lib/api/schemas";
import { MISSING_SUMMARIES_DAYS, missingSummaries } from "../../lib/missing-summaries";
import { isPatientId, isSlotId } from "../../lib/therapist-text";
import { formatClock, formatDayAndMonth } from "../../lib/time";

/** Every past meeting without a summary, newest first. The patient id is only for the link to the patient's page. */
export type MissingSummariesData = { items: { patientId: string; slotId: string; name: string; when: string }[] };

/** Anything but a 401 is "no card": the rest of the home is still shown. */
const orNull = (error: unknown) => {
  if (error instanceof ApiError && error.kind !== "unauthorized") return null;
  throw error;
};

export async function loadMissingSummaries(token: string, patients: Patient[], now: Date, timeZone: string): Promise<MissingSummariesData | null> {
  const to = now.toISOString().replace(/\.\d{3}Z$/, "Z");
  const from = new Date(now.getTime() - MISSING_SUMMARIES_DAYS * 86_400_000).toISOString().replace(/\.\d{3}Z$/, "Z");
  const slots = await listSlots(token, { from, to }).catch(orNull);
  if (!slots) return null;
  const ids = [...new Set(slots.filter((s) => s.status === "booked" && s.patient_id).map((s) => s.patient_id!))];
  const known = new Set(patients.map((p) => p.patient_id));
  const loaded = await Promise.all(
    ids.filter((id) => known.has(id)).map(async (id) => [id, await listNotes(token, id).catch(orNull)] as const),
  );
  // One patient's notes that failed to load: that patient is left out, not counted as "without a summary".
  const notes: Record<string, Note[]> = {};
  for (const [id, list] of loaded) if (list) notes[id] = list;
  const items = missingSummaries({ slots, patients, notes, now })
    .filter((m) => isPatientId(m.patientId) && isSlotId(m.slotId))
    .map((m) => ({ patientId: m.patientId, slotId: m.slotId, name: m.name, when: `${formatDayAndMonth(m.start, timeZone)}, ${formatClock(m.start, timeZone)}` }));
  return { items };
}
