import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Patient, Slot } from "./api/schemas";
import { buildSchedule, SCHEDULED_LABEL, UNKNOWN_PATIENT } from "./schedule";

const ZONE = "Asia/Jerusalem";
const side = { granted: false, updated_at: null };
const patient = (patient_id: string, display_name: string): Patient => ({
  patient_id,
  display_name,
  treatment_approaches: [],
  focus_topics: [],
  index_event: null,
  consent: { patient: side, therapist: side },
});
const PATIENTS = [patient("p1", "נועה דמו"), patient("p2", "איתי דמו")];

const slot = (start: string, over: Partial<Slot> = {}): Slot => ({
  slot_id: start,
  start_time: start,
  end_time: new Date(Date.parse(start) + 50 * 60_000).toISOString(),
  status: "booked",
  published: true,
  patient_id: "p1",
  ...over,
});
// The week of Sunday 6 December 2026 (Israel is UTC+2).
const build = (slots: Slot[], startDate = "2026-12-06", timeZone = ZONE) =>
  buildSchedule({ startDate, timeZone, slots, patients: PATIENTS });

// The machine's own zone must not matter: a dropped timeZone argument would otherwise pass in Israel.
beforeEach(() => vi.stubEnv("TZ", "America/New_York"));
afterEach(() => vi.unstubAllEnvs());

describe("the weekly summary model", () => {
  it("shows a booked slot with the patient's name and its time range", () => {
    expect(build([slot("2026-12-07T07:00:00Z")])).toEqual([
      { date: "2026-12-07", rows: [{ id: "2026-12-07T07:00:00Z", time: "09:00–09:50", name: "נועה דמו" }] },
    ]);
  });

  it("excludes a cancelled slot, although it keeps its patient_id", () => {
    expect(build([slot("2026-12-07T07:00:00Z", { status: "cancelled" })])).toEqual([]);
  });

  it("excludes a free slot", () => {
    expect(build([slot("2026-12-07T07:00:00Z", { status: "free", patient_id: null })])).toEqual([]);
  });

  it("excludes a booking the patient cancelled: free again, with no patient_id", () => {
    const days = build([
      slot("2026-12-07T07:00:00Z", { status: "free", patient_id: null }),
      slot("2026-12-07T08:00:00Z"),
    ]);
    expect(days[0].rows.map((row) => row.id)).toEqual(["2026-12-07T08:00:00Z"]);
  });

  it("converts UTC to Jerusalem time, also across the end of daylight saving", () => {
    const before = build([slot("2026-10-19T06:00:00Z")], "2026-10-18"); // UTC+3
    const after = build([slot("2026-10-26T07:00:00Z")], "2026-10-25"); // UTC+2
    expect(before[0].rows[0].time).toBe("09:00–09:50");
    expect(after[0].rows[0].time).toBe("09:00–09:50");
  });

  it("puts a slot on its Jerusalem date, not its UTC date", () => {
    // Saturday 22:30 UTC is Sunday 00:30 in Jerusalem.
    expect(build([slot("2026-12-05T22:30:00Z")])[0].date).toBe("2026-12-06");
  });

  it("uses the zone it is given", () => {
    expect(build([slot("2026-12-07T07:00:00Z")], "2026-12-06", "UTC")[0].rows[0].time).toBe("07:00–07:50");
  });

  it("gives an unknown or missing patient_id one fixed name", () => {
    const days = build([
      slot("2026-12-07T07:00:00Z", { patient_id: "gone" }),
      slot("2026-12-07T08:00:00Z", { patient_id: null }),
    ]);
    expect(days[0].rows.map((row) => row.name)).toEqual([UNKNOWN_PATIENT, UNKNOWN_PATIENT]);
  });

  it("labels a booking as scheduled, never as having taken place", () => {
    expect(SCHEDULED_LABEL).toBe("מתוכנן");
  });

  it("groups by day and sorts the days and the rows by time", () => {
    const days = build([
      slot("2026-12-09T07:00:00Z"),
      slot("2026-12-07T12:00:00Z"),
      slot("2026-12-07T07:00:00Z", { patient_id: "p2" }),
    ]);
    expect(days.map((day) => day.date)).toEqual(["2026-12-07", "2026-12-09"]);
    expect(days[0].rows.map((row) => row.time)).toEqual(["09:00–09:50", "14:00–14:50"]);
  });

  it("lists Sunday to Thursday of the asked week only", () => {
    const days = build([
      slot("2026-12-11T07:00:00Z"), // Friday
      slot("2026-12-12T07:00:00Z"), // Saturday
      slot("2026-12-13T07:00:00Z"), // next Sunday
      slot("2026-12-10T07:00:00Z"), // Thursday
    ]);
    expect(days.map((day) => day.date)).toEqual(["2026-12-10"]);
  });
});
