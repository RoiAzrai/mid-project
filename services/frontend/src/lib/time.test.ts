import { describe, expect, it } from "vitest";

import {
  formatClock,
  formatDateAndClock,
  formatDateTime,
  formatLongDate,
  msUntilNextMinute,
  weekAhead,
  withLocalDates,
  zonedToIso,
} from "./time";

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

describe("greeting date and clock (S1)", () => {
  const WINTER = new Date("2026-12-06T07:41:30Z"); // 09:41 in Israel, a Sunday

  it("shows the date and the 24-hour time in APP_TIME_ZONE, not the machine's", () => {
    expect(formatLongDate(WINTER, TZ)).toBe("יום ראשון, 6 בדצמבר 2026");
    expect(formatClock(WINTER, TZ)).toBe("09:41");
    expect(formatClock(new Date("2027-06-10T07:41:00Z"), TZ)).toBe("10:41");
  });

  it("puts the weekday and date first, then the time, in winter and in summer (DST)", () => {
    expect(formatDateAndClock(WINTER, TZ)).toBe("יום ראשון, 6 בדצמבר 2026 · 09:41");
    expect(formatDateAndClock(new Date("2027-06-10T07:41:00Z"), TZ)).toBe("יום חמישי, 10 ביוני 2027 · 10:41");
  });

  it("puts the year before the time", () => {
    const line = formatDateAndClock(WINTER, TZ);
    expect(line.indexOf("2026")).toBeLessThan(line.indexOf("09:41"));
  });

  it("moves to the next date at Israel's midnight, not UTC's", () => {
    expect(formatLongDate(new Date("2026-12-06T21:59:00Z"), TZ)).toContain("6 בדצמבר");
    expect(formatLongDate(new Date("2026-12-06T22:00:00Z"), TZ)).toContain("7 בדצמבר");
  });

  it("waits until the next whole minute", () => {
    expect(msUntilNextMinute(Date.UTC(2026, 11, 6, 7, 41, 30))).toBe(30_000);
    expect(msUntilNextMinute(Date.UTC(2026, 11, 6, 7, 41, 0))).toBe(60_000);
    expect(msUntilNextMinute(Date.UTC(2026, 11, 6, 7, 41, 59, 999))).toBe(1);
  });
});

describe("withLocalDates: ISO dates inside a text Togepy wrote", () => {
  it.each([
    ["הפגישה ב-2026-12-30.", "הפגישה ב-30/12/2026."],
    ["2026-12-30", "30/12/2026"],
    ["(2026-12-01, 2026-12-02)", "(01/12/2026, 02/12/2026)"],
    ["2026-12-01,2026-12-02", "01/12/2026,02/12/2026"],
    ["מ-2026-12-01 עד 2026-12-30", "מ-01/12/2026 עד 30/12/2026"],
    ["ביום 2026-12-30 09:00", "ביום 30/12/2026 09:00"],
  ])("shows %s as %s", (text, shown) => {
    expect(withLocalDates(text)).toBe(shown);
  });

  it.each([
    ["a full timestamp or slot id", "2026-12-30T09:00:00Z"],
    ["a note id", "20261201T090000000000Z-0123456789abcdef"],
    ["an id that holds a date", "slot-2026-12-30"],
    ["an id that starts with a date", "2026-12-30-ab12"],
    ["a file name", "report_2026-12-30.pdf 2026-12-30.pdf"],
    ["a link", "https://example.com/2026-12-30/a"],
    ["a longer number", "12026-12-30 2026-12-301"],
    ["what is not a date", "2026-13-01 2026-12-32 2026-00-10"],
    ["a time", "09:00-10:00"],
    ["a date already in this form", "30/12/2026"],
  ])("leaves %s as it is", (_, text) => {
    expect(withLocalDates(text)).toBe(text);
  });
});
