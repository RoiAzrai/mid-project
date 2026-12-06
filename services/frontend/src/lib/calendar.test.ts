import { describe, expect, it } from "vitest";

import { buildIcs, DEFAULT_TITLE, escapeIcsText, eventTitle, googleCalendarUrl, icsDataUrl } from "./calendar";

// Thursday 2026-12-10, 09:00 to 09:50 in Israel (+02:00).
const event = {
  slotId: "slot-123",
  startIso: "2026-12-10T09:00:00+02:00",
  endIso: "2026-12-10T09:50:00+02:00",
  therapistName: "ד״ר דנה דמו",
};
const NOW = new Date("2026-12-06T10:15:30.456Z");

describe("the title", () => {
  it("names the therapist", () => {
    expect(eventTitle("ד״ר דנה דמו")).toBe("פגישה עם ד״ר דנה דמו");
  });

  it.each([undefined, null, "", "   "])("falls back to the generic title for %j", (name) => {
    expect(eventTitle(name)).toBe(DEFAULT_TITLE);
    expect(DEFAULT_TITLE).toBe("פגישה ב-TheraBrief");
  });
});

describe("the Google Calendar link", () => {
  const url = new URL(googleCalendarUrl(event));

  it("is a calendar.google.com TEMPLATE link", () => {
    expect(url.origin + url.pathname).toBe("https://calendar.google.com/calendar/render");
    expect(url.searchParams.get("action")).toBe("TEMPLATE");
  });

  it("has the dates in UTC (09:00 in Israel winter is 07:00Z)", () => {
    expect(url.searchParams.get("dates")).toBe("20261210T070000Z/20261210T075000Z");
  });

  it("converts a summer time too (09:00 at +03:00 is 06:00Z)", () => {
    const summer = new URL(
      googleCalendarUrl({ ...event, startIso: "2027-06-10T09:00:00+03:00", endIso: "2027-06-10T09:50:00+03:00" }),
    );
    expect(summer.searchParams.get("dates")).toBe("20270610T060000Z/20270610T065000Z");
  });

  it("carries only the title and the dates: no details, no location, no id", () => {
    expect([...url.searchParams.keys()].sort()).toEqual(["action", "dates", "text"]);
    expect(url.searchParams.get("text")).toBe("פגישה עם ד״ר דנה דמו");
    expect(url.toString()).not.toContain("slot-123");
  });
});

describe("the .ics file", () => {
  const ics = buildIcs(event, NOW);

  it("uses CRLF line endings and ends with one", () => {
    expect(ics.endsWith("\r\n")).toBe(true);
    expect(ics.replace(/\r\n/g, "")).not.toMatch(/[\r\n]/);
  });

  it("has the calendar and event frame, a PRODID and a UID made from the slot id", () => {
    const lines = ics.split("\r\n");
    expect(lines[0]).toBe("BEGIN:VCALENDAR");
    expect(lines).toContain("VERSION:2.0");
    expect(lines.some((line) => line.startsWith("PRODID:-//TheraBrief//"))).toBe(true);
    expect(lines).toContain("UID:slot-123@therabrief");
    expect(lines).toContain("BEGIN:VEVENT");
    expect(lines).toContain("END:VEVENT");
    expect(lines.at(-2)).toBe("END:VCALENDAR");
  });

  it("has DTSTAMP, DTSTART and DTEND in UTC", () => {
    expect(ics).toContain("\r\nDTSTAMP:20261206T101530Z\r\n");
    expect(ics).toContain("\r\nDTSTART:20261210T070000Z\r\n");
    expect(ics).toContain("\r\nDTEND:20261210T075000Z\r\n");
  });

  it("strips characters from the slot id that do not belong in a UID", () => {
    expect(buildIcs({ ...event, slotId: "a b;c\r\nBEGIN:X" }, NOW)).toContain("\r\nUID:abcBEGINX@therabrief\r\n");
  });

  it("escapes backslash, semicolon, comma and newline in text", () => {
    expect(escapeIcsText("a\\b;c,d\ne")).toBe("a\\\\b\\;c\\,d\\ne");
    const tricky = buildIcs({ ...event, therapistName: "דנה; כהן, מ\nSUMMARY:x" }, NOW);
    expect(tricky).toContain("SUMMARY:פגישה עם דנה\\; כהן\\, מ\\nSUMMARY:x");
    expect(tricky.split("\r\n").filter((line) => line.startsWith("SUMMARY:"))).toHaveLength(1);
  });

  it("folds a long line at 75 octets without breaking a letter", () => {
    const long = buildIcs({ ...event, therapistName: "דנה".repeat(40) }, NOW);
    for (const line of long.split("\r\n")) expect(new TextEncoder().encode(line).length).toBeLessThanOrEqual(75);
    const unfolded = long.replace(/\r\n /g, "");
    expect(unfolded).toContain(`SUMMARY:פגישה עם ${"דנה".repeat(40)}`);
  });

  it("has no patient data, diagnosis or notes: only the title, times and ids of the event", () => {
    const names = ics.split("\r\n").map((line) => line.split(":")[0]);
    expect(names).not.toContain("DESCRIPTION");
    expect(names).not.toContain("LOCATION");
    expect(names).not.toContain("ATTENDEE");
    expect(ics).not.toMatch(/patient|מטופל|אבחנ|סיכום/i);
  });

  it("falls back to the generic title with no therapist name", () => {
    expect(buildIcs({ ...event, therapistName: undefined }, NOW)).toContain(`SUMMARY:${DEFAULT_TITLE}\r\n`);
  });

  it("is a data URL that decodes back to the file", () => {
    const url = icsDataUrl(event, NOW);
    expect(url.startsWith("data:text/calendar;charset=utf-8,")).toBe(true);
    expect(decodeURIComponent(url.split(",")[1])).toBe(ics);
  });
});
