// R5: the patient page as data (lib/meetings.ts).
import { describe, expect, it } from "vitest";

import type { Note, Slot } from "./api/schemas";
import { patientMeetings } from "./meetings";
import { meetingChoices, meetingState } from "./missing-summaries";

const NOW = new Date("2026-12-14T09:00:00Z");
const A = "2026-12-07T08:00:00Z";
const B = "2026-12-01T08:00:00Z";
const FUTURE = "2026-12-21T08:00:00Z";
const slot = (id: string, over: Partial<Slot> = {}): Slot => ({ slot_id: id, start_time: id, end_time: id, status: "booked", published: true, patient_id: "patient-1", ...over });
let counter = 0;
const note = (over: Partial<Note> = {}): Note => ({
  note_id: `2026120${++counter}T090000000000Z-0123456789abcdef`,
  patient_id: "patient-1",
  type: "written",
  status: "approved",
  text: "TEXT",
  homework: null,
  s3_key: null,
  published: false,
  created_at: "2026-12-06T09:00:00+00:00",
  updated_at: "2026-12-06T09:00:00+00:00",
  appointment_id: null,
  attempt: null,
  failed_stage: null,
  error_code: null,
  files_deleted_at: null,
  edited_at: null,
  from_brief: false,
  ...over,
});
const recording = (appointment: string, status: Note["status"]): Note => note({ type: "audio", status, appointment_id: appointment, attempt: 1 });
const group = (slots: Slot[], notes: Note[]) => patientMeetings({ slots, notes, consents: {}, patientId: "patient-1", timeZone: "Asia/Jerusalem", now: NOW });

describe("meetingState", () => {
  it.each([
    ["no note at all", [], "none"],
    ["a linked written summary", [note({ appointment_id: A })], "summary"],
    ["a linked summary saved from a brief", [note({ appointment_id: A, from_brief: true })], "none"],
    ["a draft", [recording(A, "draft")], "summary"],
    ["an approved recording", [recording(A, "approved")], "summary"],
    ["an uploaded recording that never finished (stale): not a summary, so it can be uploaded again", [recording(A, "uploaded")], "none"],
    ["a stale uploaded recording beside a written summary: still not a summary, as in ai-service", [recording(A, "uploaded"), note({ appointment_id: A })], "none"],
    ["a transcribing one", [recording(A, "transcribing")], "processing"],
    ["a summarizing one", [recording(A, "summarizing")], "processing"],
    ["a failed one", [recording(A, "failed")], "none"],
    ["a withdrawn one", [recording(A, "withdrawn")], "none"],
    ["a recording in progress beside a written summary (the recording decides first)", [note({ appointment_id: A }), recording(A, "summarizing")], "processing"],
    ["a failed recording beside a written summary", [recording(A, "failed"), note({ appointment_id: A })], "summary"],
    ["another meeting's summary", [note({ appointment_id: B })], "none"],
  ] as const)("%s is %s", (_name, notes, expected) => {
    expect(meetingState([...notes], A)).toBe(expected);
  });
});

describe("meetingState with a stale uploaded recording (decision 50)", () => {
  it("test_uploaded_only_is_none_but_transcribing_or_summarizing_still_blocks", () => {
    expect(meetingState([recording(A, "uploaded")], A)).toBe("none");
    expect(meetingState([recording(A, "uploaded"), recording(A, "uploaded")], A)).toBe("none");
    expect(meetingState([recording(A, "transcribing")], A)).toBe("processing");
    expect(meetingState([recording(A, "summarizing")], A)).toBe("processing");
  });

  it("test_draft_or_approved_still_counts_as_a_summary_beside_a_failed_or_withdrawn_one", () => {
    expect(meetingState([recording(A, "failed"), recording(A, "draft")], A)).toBe("summary");
    expect(meetingState([recording(A, "withdrawn"), recording(A, "approved")], A)).toBe("summary");
  });

  // The API lists a patient's notes oldest first, and ai-service's summary_status takes the first live one. Parity wins:
  // here the stale uploaded one comes first, so the meeting is "processing" (not a summary) as ai-service says, while the
  // row shows the newer draft (sessionViews shows the newest one that is not replaceable). Nothing is hidden: the row
  // keeps the draft, so it can be approved. This pins the disagreement so a change is deliberate.
  it("test_a_stale_uploaded_note_before_a_newer_draft_follows_ai_service_and_the_row_still_shows_the_draft", () => {
    const stale = { ...recording(A, "uploaded"), note_id: "20261207T080000000000Z-0123456789abcdef" };
    const draft = { ...recording(A, "draft"), note_id: "20261207T090000000000Z-0123456789abcdef" };
    expect(meetingState([stale, draft], A)).toBe("processing");
    const { meetings } = group([slot(A)], [stale, draft]);
    expect(meetings[0].state).toBe("processing");
    expect(meetings[0].session.recording?.noteId).toBe(draft.note_id);
    expect(meetings[0].session.recording?.status).toBe("draft");
  });
});

describe("meetingChoices", () => {
  it("lists this patient's booked meetings that started, newest first, with their state", () => {
    const choices = meetingChoices({
      slots: [slot(B), slot(A), slot(FUTURE), slot("2026-12-02T08:00:00Z", { status: "cancelled" }), slot("2026-12-03T08:00:00Z", { patient_id: "patient-2" })],
      notes: [recording(B, "transcribing")],
      patientId: "patient-1",
      now: NOW,
    });
    expect(choices.map((c) => [c.slotId, c.state])).toEqual([[A, "none"], [B, "processing"]]);
  });
});

describe("patientMeetings", () => {
  it("test_R5_upcoming_are_this_patients_booked_meetings_that_have_not_started_soonest_first", () => {
    const later = "2026-12-28T08:00:00Z";
    const { upcoming, meetings } = group([slot(later), slot(FUTURE), slot(A), slot("2026-12-22T08:00:00Z", { status: "cancelled" }), slot("2026-12-23T08:00:00Z", { patient_id: "patient-2" })], []);
    expect(upcoming.map((m) => m.slotId)).toEqual([FUTURE, later]);
    expect(meetings.map((m) => m.slotId)).toEqual([A]);
    expect(upcoming[0]).toEqual({ slotId: FUTURE, date: "יום שני, 21 בדצמבר", time: "10:00" });
  });

  it("test_R5_every_started_meeting_is_listed_newest_first_with_its_state_and_linked_notes", () => {
    const linked = note({ appointment_id: B, text: "LINKED" });
    const { meetings } = group([slot(B), slot(A)], [linked, recording(A, "summarizing")]);
    expect(meetings.map((m) => [m.slotId, m.state])).toEqual([[A, "processing"], [B, "summary"]]);
    expect(meetings[1].notes.map((n) => n.noteId)).toEqual([linked.note_id]);
    expect(meetings[0].notes).toEqual([]);
    expect(meetings[0].session.key).toBe(A);
  });

  it("test_R5_a_note_saved_from_a_brief_is_shown_in_its_meeting_but_does_not_close_it", () => {
    const { meetings, legacyNotes } = group([slot(A)], [note({ appointment_id: A, from_brief: true })]);
    expect(meetings[0].state).toBe("none");
    expect(meetings[0].notes).toHaveLength(1);
    expect(legacyNotes).toEqual([]);
  });

  it("test_R5_nothing_disappears_unlinked_notes_pdfs_and_notes_of_an_unlisted_meeting_go_to_the_legacy_group", () => {
    const unlinked = note();
    const pdf = note({ type: "pdf", status: "uploaded" });
    const elsewhere = note({ appointment_id: "2026-10-01T08:00:00Z" });
    const ofFuture = note({ appointment_id: FUTURE });
    const mine = note({ appointment_id: A });
    const { legacyNotes, meetings } = group([slot(A), slot(FUTURE)], [unlinked, pdf, elsewhere, ofFuture, mine]);
    expect(legacyNotes.map((n) => n.noteId).sort()).toEqual([unlinked, pdf, elsewhere, ofFuture].map((n) => n.note_id).sort());
    expect(meetings[0].notes.map((n) => n.noteId)).toEqual([mine.note_id]);
  });

  it("test_R5_a_recording_of_a_meeting_that_is_not_listed_is_a_legacy_session", () => {
    const lost = recording("2026-10-01T08:00:00Z", "draft");
    const future = recording(FUTURE, "approved");
    const { legacySessions, meetings } = group([slot(A), slot(FUTURE)], [lost, future, recording(A, "draft")]);
    expect(legacySessions.map((s) => s.recording?.noteId).sort()).toEqual([lost.note_id, future.note_id].sort());
    expect(meetings[0].session.recording?.status).toBe("draft");
  });

  it("test_R5_a_booked_meeting_to_come_without_a_recording_is_not_a_legacy_session", () => {
    expect(group([slot(FUTURE)], []).legacySessions).toEqual([]);
  });

  it("test_R5_meeting_state_matches_hasSummary_for_the_home_task_card", async () => {
    const { hasSummary } = await import("./missing-summaries");
    for (const status of ["uploaded", "transcribing", "summarizing", "draft", "approved", "failed", "withdrawn"] as const) {
      const notes = [recording(A, status)];
      expect(hasSummary(notes, A)).toBe(meetingState(notes, A) === "summary");
    }
  });
});
