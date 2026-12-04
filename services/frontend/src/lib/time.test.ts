import { describe, expect, it } from "vitest";

import { formatDateTime, weekAhead, zonedToIso } from "./time";

const TZ = "Asia/Jerusalem";

describe("zonedToIso: a date and time typed in APP_TIME_ZONE, sent with its offset", () => {
  it("uses +02:00 in Israel winter", () => {
    expect(zonedToIso("2026-12-10", "09:00", TZ)).toBe("2026-12-10T09:00:00+02:00");
  });

  it("uses +03:00 in Israel summer", () => {
    expect(zonedToIso("2027-06-10", "09:00", TZ)).toBe("2027-06-10T09:00:00+03:00");
  });

  it("is right just before and after the 2027 spring change (26-03, 02:00 to 03:00)", () => {
    expect(zonedToIso("2027-03-26", "01:30", TZ)).toBe("2027-03-26T01:30:00+02:00");
    expect(zonedToIso("2027-03-26", "03:30", TZ)).toBe("2027-03-26T03:30:00+03:00");
  });

  it("refuses a time that does not exist (the spring gap)", () => {
    expect(zonedToIso("2027-03-26", "02:30", TZ)).toBeNull();
  });

  it("works in UTC", () => {
    expect(zonedToIso("2026-12-10", "09:05", "UTC")).toBe("2026-12-10T09:05:00+00:00");
  });

  it.each([
    ["2026-02-30", "09:00"],
    ["2026-13-01", "09:00"],
    ["2026-12-10", "24:00"],
    ["2026-12-10", "09:60"],
    ["10/12/2026", "09:00"],
    ["2026-12-10", "9:00"],
    ["", ""],
  ])("refuses %s %s", (date, time) => {
    expect(zonedToIso(date, time, TZ)).toBeNull();
  });
});

describe("formatDateTime", () => {
  it("shows a UTC time in Israel time, in Hebrew, with Latin digits and a 24-hour clock", () => {
    const text = formatDateTime("2026-12-10T07:00:00Z", TZ);
    expect(text).toContain("10.12");
    expect(text).toContain("09:00");
    expect(text).toMatch(/[֐-׿]/);
  });

  it("shows summer times with the summer offset", () => {
    expect(formatDateTime("2027-06-10T13:30:00Z", TZ)).toContain("16:30");
  });
});

describe("weekAhead", () => {
  it("is now until 7 days later, in UTC without milliseconds", () => {
    expect(weekAhead(new Date("2026-12-04T10:15:30.123Z"))).toEqual({
      from: "2026-12-04T10:15:30Z",
      to: "2026-12-11T10:15:30Z",
    });
  });
});
