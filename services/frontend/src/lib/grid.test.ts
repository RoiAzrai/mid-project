import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Patient, Slot } from "./api/schemas";
import {
  boundsText,
  buildScheduleGrid,
  cellActions,
  dayBounds,
  focusAfter,
  fullWeekDates,
  type GridDay,
  isWorkingDay,
  offGridAppointments,
  SCHEDULED_LABEL,
  todayPatients,
  UNKNOWN_PATIENT,
  weekDates,
} from "./grid";
import { FULL_WEEKDAYS } from "./week";

const ZONE = "Asia/Jerusalem";
const patient = (patient_id: string, display_name: string): Patient => ({
  patient_id,
  display_name,
  treatment_approaches: [],
  focus_topics: [],
  index_event: null,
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
const free = (start: string, over: Partial<Slot> = {}) => slot(start, { status: "free", patient_id: null, ...over });

// The week of Sunday 6 December 2026 (Israel is UTC+2). "Now" is before it unless a test says otherwise.
const BEFORE = new Date("2026-12-01T00:00:00Z");
const build = (slots: Slot[], { start = "2026-12-06", now = BEFORE, timeZone = ZONE } = {}) =>
  buildScheduleGrid({ dates: weekDates(start), timeZone, now, slots, patients: PATIENTS });
const at = (days: GridDay[], date: string, hour: number) =>
  days.find((day) => day.date === date)!.cells.find((cell) => cell.hour === hour)!;
const filled = (days: GridDay[]) =>
  days.flatMap((day) => day.cells.filter((cell) => cell.state !== "empty").map((cell) => [day.date, cell.hour, cell.state]));

// The machine's own zone must not matter: a dropped timeZone argument would otherwise pass in Israel.
beforeEach(() => vi.stubEnv("TZ", "America/New_York"));
afterEach(() => vi.unstubAllEnvs());

describe("the schedule grid model", () => {
  it("has Sunday to Thursday, each with the hours 08 to 16", () => {
    const days = build([]);
    expect(days.map((day) => day.date)).toEqual(["2026-12-06", "2026-12-07", "2026-12-08", "2026-12-09", "2026-12-10"]);
    for (const day of days) {
      expect(day.cells.map((cell) => cell.hour)).toEqual([8, 9, 10, 11, 12, 13, 14, 15, 16]);
      expect(day.cells.every((cell) => cell.state === "empty" && !cell.hidden && cell.slotId === null)).toBe(true);
    }
    expect([at(days, "2026-12-06", 8).startText, at(days, "2026-12-06", 8).endText]).toEqual(["08:00", "08:50"]);
  });

  it("shows a booked slot with the patient's name, id and time range", () => {
    expect(at(build([slot("2026-12-07T07:00:00Z")]), "2026-12-07", 9)).toEqual({
      hour: 9,
      state: "booked",
      startText: "09:00",
      endText: "09:50",
      slotId: "2026-12-07T07:00:00Z",
      hidden: false,
      patientId: "p1",
      name: "נועה דמו",
      past: false,
      upcoming: true,
    });
  });

  it("shows only booked slots as appointments", () => {
    const days = build([
      slot("2026-12-07T07:00:00Z"),
      free("2026-12-07T08:00:00Z"),
      slot("2026-12-07T09:00:00Z", { status: "cancelled" }),
    ]);
    expect(days.flatMap((day) => day.cells).filter((cell) => cell.name !== null)).toHaveLength(1);
  });

  it("excludes a slot the therapist cancelled, although it keeps its patient_id", () => {
    const cell = at(build([slot("2026-12-07T07:00:00Z", { status: "cancelled" })]), "2026-12-07", 9);
    expect([cell.state, cell.name, cell.patientId, cell.slotId, cell.hidden]).toEqual(["empty", null, null, null, false]);
  });

  it("excludes a free slot from the appointments: it is open for booking", () => {
    const cell = at(build([free("2026-12-07T07:00:00Z")]), "2026-12-07", 9);
    expect([cell.state, cell.name, cell.slotId]).toEqual(["open", null, "2026-12-07T07:00:00Z"]);
  });

  it("shows a booking the patient cancelled as open if published, never as an appointment", () => {
    expect(at(build([free("2026-12-07T07:00:00Z")]), "2026-12-07", 9).state).toBe("open");
    expect(at(build([free("2026-12-07T07:00:00Z", { published: false })]), "2026-12-07", 9).state).toBe("empty");
  });

  it("keeps a free unpublished slot as empty, marked hidden with its id for the editor", () => {
    const cell = at(build([free("2026-12-07T07:00:00Z", { published: false })]), "2026-12-07", 9);
    expect([cell.state, cell.hidden, cell.slotId]).toEqual(["empty", true, "2026-12-07T07:00:00Z"]);
  });

  // The service gives one slot per start time; the order still must not decide.
  it("lets a booking win over an open slot of the same hour, in either order", () => {
    for (const slots of [
      [slot("2026-12-07T07:00:00Z"), free("2026-12-07T07:00:00Z")],
      [free("2026-12-07T07:00:00Z"), slot("2026-12-07T07:00:00Z")],
    ]) {
      expect(at(build(slots), "2026-12-07", 9).state).toBe("booked");
    }
  });

  it("hides a free slot that has started, and marks an ended appointment as past", () => {
    const now = new Date("2026-12-07T09:00:00Z"); // 11:00 in Jerusalem
    const days = build(
      [
        slot("2026-12-07T07:00:00Z"), // 09:00, ended
        free("2026-12-07T08:00:00Z"), // 10:00, started
        free("2026-12-07T09:00:00Z"), // 11:00, starts now
        free("2026-12-07T10:00:00Z", { published: false }), // 12:00, future
        free("2026-12-06T07:00:00Z", { published: false }), // yesterday
      ],
      { now },
    );
    expect([at(days, "2026-12-07", 9).state, at(days, "2026-12-07", 9).past]).toEqual(["booked", true]);
    expect([at(days, "2026-12-07", 10).state, at(days, "2026-12-07", 10).slotId]).toEqual(["empty", null]);
    expect(at(days, "2026-12-07", 11).state).toBe("empty");
    expect(at(days, "2026-12-07", 12).hidden).toBe(true);
    expect(at(days, "2026-12-06", 9).hidden).toBe(false);
  });

  it("does not mute an appointment that is still running", () => {
    const days = build([slot("2026-12-07T07:00:00Z")], { now: new Date("2026-12-07T07:30:00Z") });
    expect(at(days, "2026-12-07", 9).past).toBe(false);
  });

  it("converts UTC to Asia/Jerusalem, also across the end of daylight saving", () => {
    const before = build([slot("2026-10-19T06:00:00Z")], { start: "2026-10-18" }); // UTC+3
    const after = build([slot("2026-10-26T07:00:00Z")], { start: "2026-10-25" }); // UTC+2
    expect(filled(before)).toEqual([["2026-10-19", 9, "booked"]]);
    expect(filled(after)).toEqual([["2026-10-26", 9, "booked"]]);
  });

  it("keeps every hour in place in the week daylight saving starts", () => {
    // Israel moves to UTC+3 on Friday 27 March 2026: Thursday is still +2, the next Sunday +3.
    const thursday = build([slot("2026-03-26T07:00:00Z")], { start: "2026-03-22" });
    const sunday = build([slot("2026-03-29T06:00:00Z")], { start: "2026-03-29" });
    expect(filled(thursday)).toEqual([["2026-03-26", 9, "booked"]]);
    expect(filled(sunday)).toEqual([["2026-03-29", 9, "booked"]]);
  });

  it("puts a slot on its Jerusalem date, not its UTC date", () => {
    // Sunday 23:00 UTC is Monday 08:00 in Tokyo.
    const days = build([slot("2026-12-06T23:00:00Z")], { timeZone: "Asia/Tokyo" });
    expect(filled(days)).toEqual([["2026-12-07", 8, "booked"]]);
  });

  it("uses the zone it is given", () => {
    expect(filled(build([slot("2026-12-07T08:00:00Z")], { timeZone: "UTC" }))).toEqual([["2026-12-07", 8, "booked"]]);
  });

  it("falls back to one fixed name, with no link id, for an unknown or missing patient", () => {
    const days = build([
      slot("2026-12-07T07:00:00Z", { patient_id: "gone" }),
      slot("2026-12-07T08:00:00Z", { patient_id: null }),
    ]);
    for (const hour of [9, 10]) {
      expect([at(days, "2026-12-07", hour).name, at(days, "2026-12-07", hour).patientId]).toEqual([UNKNOWN_PATIENT, null]);
    }
  });

  it('labels a booking "מתוכנן", never "התקיים"', () => {
    expect(SCHEDULED_LABEL).toBe("מתוכנן");
  });

  it("orders the days and the hours by time, whatever order the service sends", () => {
    const days = build([
      slot("2026-12-09T07:00:00Z"),
      slot("2026-12-07T12:00:00Z"),
      slot("2026-12-07T07:00:00Z", { patient_id: "p2" }),
    ]);
    expect(filled(days)).toEqual([
      ["2026-12-07", 9, "booked"],
      ["2026-12-07", 14, "booked"],
      ["2026-12-09", 9, "booked"],
    ]);
  });

  it("ignores Friday, Saturday, another week, and a time the grid has no cell for", () => {
    const days = build([
      slot("2026-12-11T07:00:00Z"), // Friday
      slot("2026-12-12T07:00:00Z"), // Saturday
      slot("2026-12-13T07:00:00Z"), // next Sunday
      slot("2026-12-07T07:30:00Z"), // not on the hour
      slot("2026-12-07T05:00:00Z"), // 07:00
      slot("2026-12-07T15:00:00Z"), // 17:00
    ]);
    expect(filled(days)).toEqual([]);
  });
});

describe("appointments outside the grid", () => {
  const off = (slots: Slot[]) => offGridAppointments({ startDate: "2026-12-06", timeZone: ZONE, slots, patients: PATIENTS });

  it("lists a booked slot at 09:30 and one at 18:00, by time, with the name and the time range", () => {
    const list = off([slot("2026-12-08T16:00:00Z", { patient_id: "gone" }), slot("2026-12-07T07:30:00Z")]);
    expect(list).toEqual([
      { slotId: "2026-12-07T07:30:00Z", date: "2026-12-07", startText: "09:30", endText: "10:20", name: "נועה דמו" },
      { slotId: "2026-12-08T16:00:00Z", date: "2026-12-08", startText: "18:00", endText: "18:50", name: UNKNOWN_PATIENT },
    ]);
  });

  it("does not list a booked slot the grid shows, from 08:00 to 16:00 on the hour", () => {
    expect(off([slot("2026-12-07T06:00:00Z"), slot("2026-12-07T14:00:00Z")])).toEqual([]);
  });

  it("never lists a cancelled or a free slot", () => {
    const at0930 = "2026-12-07T07:30:00Z";
    expect(off([slot(at0930, { status: "cancelled" }), free(at0930), free("2026-12-07T16:00:00Z", { published: false })])).toEqual([]);
  });

  it("lists a booking on Friday or Saturday, and nothing from another week", () => {
    const list = off([
      slot("2026-12-11T07:00:00Z"), // Friday
      slot("2026-12-12T07:00:00Z"), // Saturday
      slot("2026-12-05T07:30:00Z"), // the week before
      slot("2026-12-13T07:30:00Z"), // the week after
    ]);
    expect(list.map((item) => item.date)).toEqual(["2026-12-11", "2026-12-12"]);
  });
});

describe("the day view", () => {
  const day = (slots: Slot[], date = "2026-12-07") => todayPatients({ date, timeZone: ZONE, slots, patients: PATIENTS });
  const bounds = (slots: Slot[], date?: string) => dayBounds(day(slots, date));

  it("has no appointments and no bounds on an empty day", () => {
    expect(day([])).toEqual([]);
    expect(dayBounds([])).toBeNull();
  });

  it("starts and ends with the only appointment", () => {
    const one = bounds([slot("2026-12-07T09:00:00Z")]);
    expect(one).toEqual({ start: "11:00", end: "11:50" });
    expect(boundsText(one!)).toBe("מתחיל ב-11:00, מסיים ב-11:50");
  });

  it("takes the first start and the last end, whatever order they come in", () => {
    const slots = [slot("2026-12-07T13:00:00Z"), slot("2026-12-07T09:00:00Z"), slot("2026-12-07T11:00:00Z", { patient_id: "p2" })];
    expect(boundsText(bounds(slots)!)).toBe("מתחיל ב-11:00, מסיים ב-15:50");
    expect(day(slots).map((item) => item.startText)).toEqual(["11:00", "13:00", "15:00"]);
    // dayBounds itself does not rely on the order of its input.
    expect(dayBounds([...day(slots)].reverse())).toEqual({ start: "11:00", end: "15:50" });
  });

  it("reads the end from end_time, not from the start plus 50 minutes", () => {
    expect(bounds([slot("2026-12-07T09:00:00Z", { end_time: "2026-12-07T10:30:00Z" })])!.end).toBe("12:30");
    // A long first appointment can end after a later one.
    const long = slot("2026-12-07T09:00:00Z", { end_time: "2026-12-07T12:00:00Z" });
    expect(bounds([long, slot("2026-12-07T10:00:00Z")])!.end).toBe("14:00");
  });

  it("counts an appointment the grid cannot place", () => {
    const slots = [slot("2026-12-07T05:30:00Z"), slot("2026-12-07T09:00:00Z"), slot("2026-12-07T16:00:00Z")];
    expect(bounds(slots)).toEqual({ start: "07:30", end: "18:50" });
  });

  it("never counts a cancelled or a free slot", () => {
    const slots = [
      slot("2026-12-07T06:00:00Z", { status: "cancelled" }),
      slot("2026-12-07T09:00:00Z"),
      free("2026-12-07T13:00:00Z"),
      free("2026-12-07T14:00:00Z", { published: false }),
    ];
    expect(day(slots)).toHaveLength(1);
    expect(bounds(slots)).toEqual({ start: "11:00", end: "11:50" });
  });

  it("keeps only the day in Jerusalem, not the UTC date", () => {
    const slots = [
      slot("2026-12-06T22:30:00Z"), // 00:30 today
      slot("2026-12-07T22:30:00Z"), // 00:30 tomorrow
      slot("2026-12-06T09:00:00Z"), // yesterday
    ];
    expect(day(slots).map((item) => item.startText)).toEqual(["00:30"]);
  });

  it("converts to Jerusalem time on the days daylight saving changes", () => {
    // 29 March 2026 is already UTC+3; 25 October 2026 is already UTC+2.
    expect(bounds([slot("2026-03-29T06:00:00Z")], "2026-03-29")).toEqual({ start: "09:00", end: "09:50" });
    expect(bounds([slot("2026-10-25T07:00:00Z")], "2026-10-25")).toEqual({ start: "09:00", end: "09:50" });
  });

  it("gives each appointment a name and a link id, with the fallback for an unknown patient", () => {
    const list = day([slot("2026-12-07T09:00:00Z"), slot("2026-12-07T10:00:00Z", { patient_id: "gone" })]);
    expect(list.map((item) => [item.name, item.patientId])).toEqual([
      ["נועה דמו", "p1"],
      [UNKNOWN_PATIENT, null],
    ]);
  });

  it("works Sunday to Thursday, not Friday or Saturday", () => {
    expect(["2026-12-06", "2026-12-07", "2026-12-08", "2026-12-09", "2026-12-10"].every(isWorkingDay)).toBe(true);
    expect(isWorkingDay("2026-12-11")).toBe(false);
    expect(isWorkingDay("2026-12-12")).toBe(false);
  });
});

describe("what the availability editor offers on a cell", () => {
  const now = new Date("2026-12-07T09:00:00Z"); // Monday 11:00 in Jerusalem
  const actions = (slots: Slot[], hour: number, date = "2026-12-07") => cellActions(at(build(slots, { now }), date, hour));
  const AT_NOON = "2026-12-07T10:00:00Z"; // 12:00

  it("offers opening an empty future hour", () => {
    expect(actions([], 12)).toEqual(["open"]);
    expect(actions([slot(AT_NOON, { status: "cancelled" })], 12)).toEqual(["open"]);
  });

  it("offers hiding or cancelling an open slot", () => {
    expect(actions([free(AT_NOON)], 12)).toEqual(["hide", "cancel"]);
  });

  it("offers publishing or cancelling a hidden slot", () => {
    expect(actions([free(AT_NOON, { published: false })], 12)).toEqual(["publish", "cancel"]);
  });

  it("offers nothing on a booked slot, so a booking is never cancelled from here", () => {
    expect(actions([slot(AT_NOON)], 12)).toEqual([]);
  });

  it("offers nothing on an hour that has started or passed", () => {
    expect(actions([], 11)).toEqual([]); // starts now
    expect(actions([], 9)).toEqual([]);
    expect(actions([], 16, "2026-12-06")).toEqual([]);
    expect(actions([free("2026-12-07T08:00:00Z")], 10)).toEqual([]);
    expect(actions([free("2026-12-07T08:00:00Z", { published: false })], 10)).toEqual([]);
  });
});

describe("where the keyboard goes after a write in the editor", () => {
  const AT_NOON = "2026-12-07T10:00:00Z"; // Monday 12:00
  const last = { date: "2026-12-07", hour: 12 };
  const target = (slots: Slot[], action: "open" | "hide" | "publish" | "cancel", now = BEFORE) =>
    focusAfter(build(slots, { now }), { ...last, action });

  it("stays on the same control when the cell still has it", () => {
    expect(target([free(AT_NOON)], "cancel")).toEqual({ ...last, action: "cancel" });
  });

  it("takes the cell's first control when its controls changed", () => {
    expect(target([free(AT_NOON, { published: false })], "hide")).toEqual({ ...last, action: "publish" });
    expect(target([free(AT_NOON)], "publish")).toEqual({ ...last, action: "hide" });
    expect(target([free(AT_NOON)], "open")).toEqual({ ...last, action: "hide" });
    expect(target([], "cancel")).toEqual({ ...last, action: "open" });
  });

  it("goes to the nearest hour of that day when the cell has no control any more", () => {
    expect(target([slot(AT_NOON)], "cancel")).toEqual({ date: "2026-12-07", hour: 13, action: "open" });
    expect(target([slot(AT_NOON), slot("2026-12-07T11:00:00Z")], "cancel")).toEqual({ date: "2026-12-07", hour: 11, action: "open" });
  });

  it("goes to the nearest day when that day has no control, and nowhere when the week has none", () => {
    expect(target([], "open", new Date("2026-12-07T15:00:00Z"))).toEqual({ date: "2026-12-08", hour: 12, action: "open" });
    expect(target([], "open", new Date("2027-01-01T00:00:00Z"))).toBeNull();
  });
});

describe("the whole week (the weekly summary page)", () => {
  const FRIDAY = "2026-12-11T07:00:00Z"; // 09:00 in Israel
  const SATURDAY = "2026-12-12T07:00:00Z";

  it("lists Sunday to Saturday, and the editor's list stays Sunday to Thursday", () => {
    expect(fullWeekDates("2026-12-06")).toEqual(["2026-12-06", "2026-12-07", "2026-12-08", "2026-12-09", "2026-12-10", "2026-12-11", "2026-12-12"]);
    expect(weekDates("2026-12-06")).toHaveLength(5);
  });

  it("places a Friday and a Saturday booking in a cell when asked for the whole week, and not by default", () => {
    const now = new Date("2026-12-06T08:00:00Z");
    const input = { timeZone: ZONE, now, slots: [slot(FRIDAY), slot(SATURDAY)], patients: PATIENTS };
    const booked = (days: GridDay[]) => days.flatMap((d) => d.cells.filter((c) => c.state === "booked").map(() => d.date));
    expect(booked(buildScheduleGrid({ ...input, dates: fullWeekDates("2026-12-06"), weekdays: FULL_WEEKDAYS }))).toEqual(["2026-12-11", "2026-12-12"]);
    expect(booked(buildScheduleGrid({ ...input, dates: weekDates("2026-12-06") }))).toEqual([]);
    expect(offGridAppointments({ startDate: "2026-12-06", ...input, weekdays: FULL_WEEKDAYS })).toEqual([]);
    expect(offGridAppointments({ startDate: "2026-12-06", ...input })).toHaveLength(2);
  });
});
