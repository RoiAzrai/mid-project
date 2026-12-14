// Past meetings without a summary, for the home tasks card. The definition is ai-service's (assistant_tools.py
// summary_status and without_summary): a booked meeting has a summary when the first of its recordings that is not
// failed or withdrawn is a draft (ready) or approved. No recording, only failed ones, or one still being processed
// is "without a summary" (the label of one stuck in `uploaded` is "none" here, not "processing"). With no live recording, a written note linked to the meeting (and not saved from a brief)
// closes it too. Only meetings that already started are listed. Names stay on the page: nothing here logs.
import type { Note, Patient, Slot } from "./api/schemas";

/** How far back the home card looks. */
export const MISSING_SUMMARIES_DAYS = 14;
export type MissingSummary = { patientId: string; slotId: string; name: string; start: Date };

/** What a meeting's summary is: there is one, a recording is being made into one, or there is none. */
export type MeetingState = "summary" | "processing" | "none";

/**
 * The state of one meeting. A live recording decides first: the first one in the service's order (oldest first, as in
 * ai-service's summary_status): a draft or an approved one is a summary; one that is transcribing or summarizing is
 * processing; a failed or withdrawn one is ignored. With no live recording, a written note linked to the meeting (and
 * not saved from a brief) closes it.
 *
 * Summary or not is exactly ai-service's. The one difference is the label: when every live recording is `uploaded`
 * (an upload that started and never finished) ai-service says "processing"; here it is "none", so the therapist can
 * upload again (the server allows it once the form has expired and refuses otherwise). Both mean "not a summary", so
 * the home card and ai-service list the meeting alike.
 */
export function meetingState(notes: Note[], slotId: string): MeetingState {
  const live = notes.filter((n) => n.type === "audio" && n.appointment_id === slotId && n.status !== "failed" && n.status !== "withdrawn");
  if (live.length > 0 && live.every((n) => n.status === "uploaded")) return "none";
  if (live.length > 0) return live[0].status === "draft" || live[0].status === "approved" ? "summary" : "processing";
  return notes.some((n) => n.type !== "audio" && n.appointment_id === slotId && !n.from_brief) ? "summary" : "none";
}

/** True when the appointment has a ready or approved summary: the test of ai-service's without_summary. */
export function hasSummary(notes: Note[], slotId: string): boolean {
  return meetingState(notes, slotId) === "summary";
}

/** A meeting of the patient that already started, with the state of its summary. */
export type MeetingChoice = { slotId: string; start: Date; state: MeetingState };

/**
 * One patient's booked meetings that already started, newest first, each with its state (the rule of meetingState).
 * A meeting that has not started is never listed: a summary is written after it.
 */
export function meetingChoices({ slots, notes, patientId, now }: { slots: Slot[]; notes: Note[]; patientId: string; now: Date }): MeetingChoice[] {
  return slots
    .filter((slot) => slot.status === "booked" && slot.patient_id === patientId && Date.parse(slot.start_time) <= now.getTime())
    .map((slot) => ({ slotId: slot.slot_id, start: new Date(slot.start_time), state: meetingState(notes, slot.slot_id) }))
    .sort((a, b) => b.start.getTime() - a.start.getTime());
}

/** Newest first. `notes` is each patient's notes by patient id; a patient whose notes are missing is skipped, never guessed. */
export function missingSummaries({
  slots,
  patients,
  notes,
  now,
}: {
  slots: Slot[];
  patients: Patient[];
  notes: Record<string, Note[]>;
  now: Date;
}): MissingSummary[] {
  const names = new Map(patients.map((p) => [p.patient_id, p.display_name]));
  return slots
    .filter((slot) => slot.status === "booked" && slot.patient_id !== null && Date.parse(slot.start_time) <= now.getTime())
    .filter((slot) => names.has(slot.patient_id!) && slot.patient_id! in notes && !hasSummary(notes[slot.patient_id!], slot.slot_id))
    .map((slot) => ({ patientId: slot.patient_id!, slotId: slot.slot_id, name: names.get(slot.patient_id!)!, start: new Date(slot.start_time) }))
    .sort((a, b) => b.start.getTime() - a.start.getTime());
}
