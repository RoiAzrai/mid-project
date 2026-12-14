import { describe, expect, it } from "vitest";

import type { Note, Patient, Slot } from "./api/schemas";
import { hasSummary, missingSummaries } from "./missing-summaries";

const SLOT_ID = "2026-12-06T08:00:00Z";
const NOW = new Date("2026-12-07T06:00:00Z");

const slot = (over: Partial<Slot> = {}): Slot => ({
  slot_id: SLOT_ID,
  start_time: SLOT_ID,
  end_time: "2026-12-06T08:50:00Z",
  status: "booked",
  published: true,
  patient_id: "patient-1",
  ...over,
});
const note = (over: Partial<Note> = {}): Note => ({
  note_id: "20261206T090000000000Z-0123456789abcdef",
  patient_id: "patient-1",
  type: "audio",
  status: "draft",
  text: "TEXT",
  homework: null,
  s3_key: null,
  published: false,
  created_at: "2026-12-06T09:00:00+00:00",
  updated_at: "2026-12-06T09:00:00+00:00",
  appointment_id: SLOT_ID,
  attempt: 1,
  failed_stage: null,
  error_code: null,
  files_deleted_at: null,
  edited_at: null,
  from_brief: false,
  ...over,
});
const patients = [{ patient_id: "patient-1", display_name: "נועה דמו" }] as Patient[];

// The definition is ai-service's (assistant_tools.py summary_status and without_summary).
describe("a meeting with a summary", () => {
  it.each([
    ["a draft", [note({ status: "draft" })], true],
    ["an approved one", [note({ status: "approved" })], true],
    ["no recording", [], false],
    ["one being processed", [note({ status: "summarizing" })], false],
    ["only a failed one", [note({ status: "failed" })], false],
    ["only a withdrawn one", [note({ status: "withdrawn" })], false],
    ["a failed one and a draft", [note({ status: "failed" }), note({ status: "draft" })], true],
    ["a written note on the same day (not a recording)", [note({ type: "written", appointment_id: null })], false],
    ["a written note linked to the meeting", [note({ type: "written", status: "approved", appointment_id: SLOT_ID })], true],
    ["a linked written note saved from a brief", [note({ type: "written", status: "approved", appointment_id: SLOT_ID, from_brief: true })], false],
    ["a written note linked to another meeting", [note({ type: "written", status: "approved", appointment_id: "2026-12-05T08:00:00Z" })], false],
    ["a linked written note and a recording still being processed", [note({ type: "written", status: "approved", appointment_id: SLOT_ID }), note({ status: "summarizing" })], false],
    ["a linked written note and a failed recording", [note({ status: "failed" }), note({ type: "written", status: "approved", appointment_id: SLOT_ID })], true],
    ["a recording of another meeting", [note({ appointment_id: "2026-12-05T08:00:00Z" })], false],
  ])("%s", (_name, notes, expected) => {
    expect(hasSummary(notes, SLOT_ID)).toBe(expected);
  });
});

describe("missingSummaries", () => {
  const list = (slots: Slot[], notes: Record<string, Note[]> = { "patient-1": [] }) => missingSummaries({ slots, patients, notes, now: NOW });

  it("lists booked meetings that already started, newest first", () => {
    const older = slot({ slot_id: "2026-12-05T08:00:00Z", start_time: "2026-12-05T08:00:00Z" });
    expect(list([older, slot()]).map((m) => m.start.toISOString())).toEqual(["2026-12-06T08:00:00.000Z", "2026-12-05T08:00:00.000Z"]);
  });

  it("leaves out future, free, cancelled and unknown-patient meetings and those with a summary", () => {
    const future = slot({ slot_id: "2026-12-08T08:00:00Z", start_time: "2026-12-08T08:00:00Z" });
    expect(list([future, slot({ status: "free", patient_id: null }), slot({ status: "cancelled" }), slot({ patient_id: "patient-9" })])).toEqual([]);
    expect(list([slot()], { "patient-1": [note()] })).toEqual([]);
  });

  it("does not guess when a patient's notes could not be read", () => {
    expect(list([slot()], {})).toEqual([]);
  });
});

describe("a meeting with only a linked written note", () => {
  it("test_a_meeting_with_only_a_linked_written_note_is_not_listed", () => {
    const linked = note({ type: "written", status: "approved", appointment_id: SLOT_ID });
    expect(missingSummaries({ slots: [slot()], patients, notes: { "patient-1": [linked] }, now: NOW })).toEqual([]);
  });
});
