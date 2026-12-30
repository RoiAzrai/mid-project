// The patient page, as data (decision 50): the meetings to come, every meeting that started with the state of its
// summary, and what is left over so nothing disappears. Clinical text stays in the notes: nothing here logs.
import type { Consents, Note, Slot } from "./api/schemas";
import { meetingState, type MeetingState } from "./missing-summaries";
import { sessionViews, type SessionView } from "./recordings";
import { noteViews, type NoteView } from "./therapist-text";
import { formatClock, formatDayAndMonth } from "./time";

export type UpcomingMeeting = { slotId: string; date: string; time: string };

/** One meeting that already started. `session` holds its consent and its recording; `notes` the written summaries linked to it. */
export type MeetingView = {
  slotId: string;
  /** "יום שני, 7 בדצמבר, 10:00": for the new-summary link's label. */
  when: string;
  state: MeetingState;
  session: SessionView;
  notes: NoteView[];
};

export type PatientMeetings = {
  upcoming: UpcomingMeeting[];
  meetings: MeetingView[];
  /** Notes and PDFs that belong to no meeting that started here: saved before summaries were linked, or linked to a meeting this page does not list. */
  legacyNotes: NoteView[];
  /** Recordings of such a meeting. */
  legacySessions: SessionView[];
};

type Input = { slots: Slot[]; notes: Note[]; consents: Consents; patientId: string; timeZone: string; now: Date };

/** Booked meetings of this patient only. Started ones, newest first; upcoming ones, soonest first. */
export function patientMeetings({ slots, notes, consents, patientId, timeZone, now }: Input): PatientMeetings {
  const day = (iso: string) => formatDayAndMonth(new Date(iso), timeZone);
  const clock = (iso: string) => formatClock(new Date(iso), timeZone);
  const when = (iso: string) => `${day(iso)}, ${clock(iso)}`;
  const own = slots.filter((slot) => slot.status === "booked" && slot.patient_id === patientId);
  const started = own.filter((slot) => Date.parse(slot.start_time) <= now.getTime());
  const startedIds = new Set(started.map((slot) => slot.slot_id));

  const sessions = sessionViews({ slots, notes, consents, patientId, timeZone });
  const sessionOf = new Map(sessions.map((session) => [session.key, session]));
  const written = noteViews(notes, patientId, timeZone);

  const meetings = started
    .map((slot): MeetingView & { start: number } => ({
      slotId: slot.slot_id,
      when: when(slot.start_time),
      state: meetingState(notes, slot.slot_id),
      // sessionViews makes one row for every booked appointment, so this exists.
      session: sessionOf.get(slot.slot_id)!,
      notes: written.filter((note) => note.appointmentId === slot.slot_id),
      start: Date.parse(slot.start_time),
    }))
    .sort((a, b) => b.start - a.start)
    .map(({ start: _, ...meeting }) => meeting);

  return {
    upcoming: own
      .filter((slot) => !startedIds.has(slot.slot_id))
      .sort((a, b) => Date.parse(a.start_time) - Date.parse(b.start_time))
      .map((slot) => ({ slotId: slot.slot_id, date: day(slot.start_time), time: clock(slot.start_time) })),
    meetings,
    legacyNotes: written.filter((note) => !note.appointmentId || !startedIds.has(note.appointmentId)),
    // A booked meeting to come has a row in sessionViews too: it is not a leftover unless it holds a recording.
    legacySessions: sessions.filter((session) => !(session.appointmentId && startedIds.has(session.appointmentId)) && session.recording !== null),
  };
}
