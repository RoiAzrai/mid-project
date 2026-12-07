import { describe, expect, it } from "vitest";

import type { Appointment, PatientSlot } from "./api/schemas";
import { addDays, buildWeek, GRID_HOURS, parseWeekOffset, slotCell, weekRange, weekStart } from "./week";

const TZ = "Asia/Jerusalem";
// Sunday 2026-12-06 is the first day of the week that contains Wednesday 2026-12-09.
const NOW = new Date("2026-12-09T10:00:00Z"); // 12:00 in Israel
const slot = (id: string, start: string): PatientSlot => ({ slot_id: id, start_time: start, end_time: start });
const mineAt = (id: string, start: string, status: Appointment["status"] = "booked"): Appointment => ({
  ...slot(id, start),
  status,
});

describe("the week starts on Sunday, in the app zone", () => {
  it("finds the Sunday for any day of the week", () => {
    for (const day of ["2026-12-06", "2026-12-07", "2026-12-09", "2026-12-12"]) {
      expect(weekStart(new Date(`${day}T12:00:00Z`), TZ)).toBe("2026-12-06");
    }
    expect(weekStart(new Date("2026-12-13T12:00:00Z"), TZ)).toBe("2026-12-13");
  });

  it("uses the zone's date, not the UTC date (Saturday 23:30 UTC is already Sunday in Israel)", () => {
    expect(weekStart(new Date("2026-12-05T23:30:00Z"), TZ)).toBe("2026-12-06");
  });

  it("moves by whole weeks", () => {
    expect(weekStart(NOW, TZ, 1)).toBe("2026-12-13");
    expect(weekStart(NOW, TZ, 3)).toBe("2026-12-27");
  });

  it("adds days across a month and a year", () => {
    expect(addDays("2026-12-30", 3)).toBe("2027-01-02");
  });
});

describe("the from and to sent to the service", () => {
  it("is Sunday 00:00 to the next Sunday 00:00, with the winter offset", () => {
    expect(weekRange("2026-12-06", TZ)).toEqual({ from: "2026-12-06T00:00:00+02:00", to: "2026-12-13T00:00:00+02:00" });
  });

  it("changes offset inside the week that has the spring DST change (2027-03-26)", () => {
    expect(weekRange("2027-03-21", TZ)).toEqual({ from: "2027-03-21T00:00:00+02:00", to: "2027-03-28T00:00:00+03:00" });
  });

  it("changes offset inside the week that has the autumn DST change (2026-10-25)", () => {
    // The clocks go back on Sunday 02:00, after that Sunday's midnight: the week starts at +03:00 and ends at +02:00.
    expect(weekRange("2026-10-25", TZ)).toEqual({ from: "2026-10-25T00:00:00+03:00", to: "2026-11-01T00:00:00+02:00" });
    expect(weekRange("2026-10-18", TZ)).toEqual({ from: "2026-10-18T00:00:00+03:00", to: "2026-10-25T00:00:00+03:00" });
  });
});

describe("a slot start becomes a grid cell", () => {
  it("places a 08:00 slot (06:00Z in winter) in the 08 row", () => {
    expect(slotCell("2026-12-09T06:00:00Z", TZ)).toEqual({ date: "2026-12-09", hour: 8 });
  });

  it("reads the hour in the zone also in summer (08:00 is 05:00Z)", () => {
    expect(slotCell("2027-06-09T05:00:00Z", TZ)).toEqual({ date: "2027-06-09", hour: 8 });
  });

  it("keeps the cell at 08:00 on both sides of the DST change", () => {
    expect(slotCell("2027-03-25T06:00:00Z", TZ)).toEqual({ date: "2027-03-25", hour: 8 }); // Thursday, +02:00
    expect(slotCell("2027-03-28T05:00:00Z", TZ)).toEqual({ date: "2027-03-28", hour: 8 }); // Sunday, +03:00
  });

  it("ignores a start that is not on the full hour", () => {
    expect(slotCell("2026-12-09T06:30:00Z", TZ)).toBeNull();
    expect(slotCell("2026-12-09T06:00:30Z", TZ)).toBeNull();
  });

  it("ignores Friday and Saturday", () => {
    expect(slotCell("2026-12-11T07:00:00Z", TZ)).toBeNull(); // Friday 09:00
    expect(slotCell("2026-12-12T07:00:00Z", TZ)).toBeNull(); // Saturday 09:00
  });

  it("ignores hours outside 08:00 to 16:00", () => {
    expect(slotCell("2026-12-09T05:00:00Z", TZ)).toBeNull(); // 07:00
    expect(slotCell("2026-12-09T15:00:00Z", TZ)).toBeNull(); // 17:00
    expect(slotCell("2026-12-09T14:00:00Z", TZ)).toEqual({ date: "2026-12-09", hour: 16 });
  });

  it("ignores text that is not a time", () => {
    expect(slotCell("soon", TZ)).toBeNull();
  });
});

describe("the grid", () => {
  const build = (open: PatientSlot[], mine: Appointment[] = [], now = NOW) =>
    buildWeek({ startDate: "2026-12-06", timeZone: TZ, now, open, mine });
  const cell = (week: ReturnType<typeof build>, date: string, hour: number) =>
    week.days.find((day) => day.date === date)!.cells.find((c) => c.hour === hour)!;

  it("has seven days, Sunday first, and nine hourly rows on Sunday to Thursday", () => {
    const week = build([]);
    expect(week.days.map((day) => day.weekday)).toEqual([0, 1, 2, 3, 4, 5, 6]);
    expect(week.endDate).toBe("2026-12-12");
    expect(GRID_HOURS).toHaveLength(9);
    for (const day of week.days.slice(0, 5)) expect(day.cells.map((c) => c.hour)).toEqual(GRID_HOURS);
  });

  it("marks a day past only when every hour has started", () => {
    const week = build([]);
    expect(week.days.map((day) => day.past)).toEqual([true, true, true, false, false, false, false]); // Wed 12:00: 13:00 is still ahead
    expect(build([], [], new Date("2026-12-09T14:30:00Z")).days[3].past).toBe(true); // Wed 16:30: the 16:00 hour has started
  });

  it("gives Friday and Saturday no cells", () => {
    const week = build([]);
    expect(week.days[5]).toMatchObject({ active: false, cells: [] });
    expect(week.days[6]).toMatchObject({ active: false, cells: [] });
  });

  it("shows each 50-minute cell as 08:00 to 08:50", () => {
    expect(cell(build([]), "2026-12-10", 8)).toMatchObject({ startText: "08:00", endText: "08:50" });
  });

  it("marks a returned future slot free, and carries its id", () => {
    const week = build([slot("s1", "2026-12-10T07:00:00Z")]); // Thursday 09:00
    expect(cell(week, "2026-12-10", 9)).toMatchObject({ state: "free", slotId: "s1" });
  });

  it("marks a cell with no slot (booked by others, unpublished, cancelled) unavailable", () => {
    expect(cell(build([]), "2026-12-10", 9)).toMatchObject({ state: "unavailable", slotId: null });
  });

  it("marks my own booked appointment mine, never free", () => {
    const week = build([], [mineAt("m1", "2026-12-10T07:00:00Z")]);
    expect(cell(week, "2026-12-10", 9)).toMatchObject({ state: "mine", slotId: "m1" });
  });

  it("gives an ended appointment of mine no slot id, so it cannot be cancelled", () => {
    const week = build([], [mineAt("m1", "2026-12-07T06:00:00Z")]);
    expect(cell(week, "2026-12-07", 8)).toMatchObject({ state: "mine", slotId: null });
  });

  it("does not show a cancelled appointment as mine", () => {
    const week = build([], [mineAt("m1", "2026-12-10T07:00:00Z", "cancelled")]);
    expect(cell(week, "2026-12-10", 9).state).toBe("unavailable");
  });

  it("marks a cell that has started past, even if a slot came back for it", () => {
    const week = build([slot("s1", "2026-12-09T08:00:00Z")]); // Wednesday 10:00, now is 12:00
    expect(cell(week, "2026-12-09", 10).state).toBe("past");
    expect(cell(week, "2026-12-09", 13).state).toBe("unavailable");
  });

  it("treats a cell that starts exactly now as past, and one a minute later as free", () => {
    const open = [slot("s1", "2026-12-09T10:00:00Z")]; // Wednesday 12:00
    expect(cell(build(open, [], new Date("2026-12-09T10:00:00Z")), "2026-12-09", 12).state).toBe("past");
    expect(cell(build(open, [], new Date("2026-12-09T09:59:00Z")), "2026-12-09", 12).state).toBe("free");
  });

  it("makes every cell of an earlier day past", () => {
    expect(cell(build([]), "2026-12-07", 8).state).toBe("past");
  });

  it("lets mine win over past", () => {
    expect(cell(build([], [mineAt("m1", "2026-12-07T06:00:00Z")]), "2026-12-07", 8).state).toBe("mine");
  });

  it("ignores returned slots that do not fit the grid", () => {
    const week = build([
      slot("half", "2026-12-10T07:30:00Z"),
      slot("fri", "2026-12-11T07:00:00Z"),
      slot("early", "2026-12-10T05:00:00Z"),
    ]);
    const states = week.days.flatMap((day) => day.cells.map((c) => c.state));
    expect(states).not.toContain("free");
  });

  it("builds a week with a DST change on the right cells (2027-03-21 to 27, change on Friday)", () => {
    const week = buildWeek({
      startDate: "2027-03-21",
      timeZone: TZ,
      now: new Date("2027-03-20T00:00:00Z"),
      open: [slot("thu", "2027-03-25T06:00:00Z"), slot("sun-next", "2027-03-28T05:00:00Z")],
      mine: [],
    });
    expect(cell(week, "2027-03-25", 8)).toMatchObject({ state: "free", slotId: "thu", startIso: "2027-03-25T08:00:00+02:00" });
    // The next Sunday is outside this week: its slot has no cell here.
    expect(week.days.flatMap((day) => day.cells).filter((c) => c.state === "free")).toHaveLength(1);
  });
});

describe("?week=", () => {
  it.each([
    [undefined, 0],
    ["0", 0],
    ["2", 2],
    ["-1", 0],
    ["abc", 0],
    ["1.5", 0],
    ["99999", 0],
    ["500", 104],
    [["1", "2"], 0],
  ])("reads %j as %i", (value, expected) => {
    expect(parseWeekOffset(value)).toBe(expected);
  });
});
