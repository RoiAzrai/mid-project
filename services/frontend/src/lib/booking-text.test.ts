import { describe, expect, it } from "vitest";

import { API_ERROR_KINDS } from "./api/client";
import {
  appointmentWhen,
  BOOKING_MESSAGES,
  bookingErrorMessage,
  cancelErrorMessage,
  cellName,
  dayStatus,
  dayStatusText,
  listedCells,
  confirmText,
  weekdayName,
  weekRangeText,
} from "./booking-text";
import type { Cell, Day } from "./week";

const cell = (state: Cell["state"]): Cell => ({
  hour: 9,
  state,
  slotId: "x",
  startText: "09:00",
  endText: "09:50",
  startIso: "2026-12-10T09:00:00+02:00",
});

describe("error mapping", () => {
  it("booking: 409 says the slot was taken", () => {
    expect(bookingErrorMessage("conflict")).toBe("השעה נתפסה, בחר שעה אחרת");
  });

  it("booking: 404 says the slot is not available", () => {
    expect(bookingErrorMessage("not-found")).toBe("השעה אינה זמינה");
  });

  it("booking: anything else is the generic Hebrew text", () => {
    for (const kind of API_ERROR_KINDS.filter((k) => k !== "conflict" && k !== "not-found")) {
      expect(bookingErrorMessage(kind)).toBe(BOOKING_MESSAGES.generic);
    }
  });

  it("cancel: 403 is a permission text, 409 says there is nothing to cancel", () => {
    expect(cancelErrorMessage("forbidden")).toBe(BOOKING_MESSAGES.cancelForbidden);
    expect(cancelErrorMessage("conflict")).toBe(BOOKING_MESSAGES.cancelNothing);
  });

  it("every message is Hebrew and never holds a URL, an id or an HTTP status", () => {
    for (const kind of API_ERROR_KINDS) {
      for (const text of [bookingErrorMessage(kind), cancelErrorMessage(kind)]) {
        expect(text).toMatch(/[א-ת]/);
        expect(text).not.toMatch(/http|HTTP|\d{3}|slot/);
      }
    }
  });
});

describe("labels", () => {
  it("names the weekday in Hebrew", () => {
    expect(weekdayName("2026-12-10")).toBe("יום חמישי");
    expect(weekdayName("2026-12-06")).toBe("יום ראשון");
  });

  it("writes the week range", () => {
    expect(weekRangeText("2026-12-06", "2026-12-12")).toContain("דצמבר");
    expect(weekRangeText("2026-12-06", "2026-12-12")).toContain("2026");
  });

  it("gives a cell the full name: day, date, time range and state", () => {
    expect(cellName({ date: "2026-12-10" }, cell("free"))).toBe("יום חמישי, 10 בדצמבר, 09:00 עד 09:50, פנוי");
    expect(cellName({ date: "2026-12-10" }, cell("mine"))).toBe("יום חמישי, 10 בדצמבר, 09:00 עד 09:50, התור שלי");
  });

  it("asks before booking", () => {
    expect(confirmText({ date: "2026-12-10" }, cell("free"))).toBe("לקבוע תור ביום חמישי בתאריך 10 בדצמבר בשעה 09:00?");
  });

  it("shows an appointment in the app zone", () => {
    expect(appointmentWhen("2026-12-10T07:00:00Z", "2026-12-10T07:50:00Z", "Asia/Jerusalem")).toEqual({
      day: "יום חמישי, 10 בדצמבר",
      range: "09:00–09:50",
    });
  });
});

describe("day status and listed cells", () => {
  const day = (over: Partial<Day>, states: Cell["state"][] = []): Day => ({
    date: "2026-12-10",
    weekday: 4,
    active: true,
    past: false,
    cells: states.map((state) => cell(state)),
    ...over,
  });

  it("is פנוי when there is a free hour, even on a day that is past in part", () => {
    expect(dayStatusText(dayStatus(day({}, ["past", "free"])))).toBe("פנוי");
  });

  it("is אין שעות for an active day with nothing free, and עבר when the whole day is past", () => {
    expect(dayStatusText(dayStatus(day({}, ["unavailable", "mine"])))).toBe("יש לך תור");
    expect(dayStatusText(dayStatus(day({}, ["unavailable"])))).toBe("אין שעות");
    expect(dayStatusText(dayStatus(day({ past: true }, ["past"])))).toBe("עבר");
  });

  it("is לא פעיל for an inactive day", () => {
    expect(dayStatusText(dayStatus(day({ active: false, past: false }, [])))).toBe("לא פעיל");
  });

  it("lists only free and mine", () => {
    const listed = listedCells(day({}, ["free", "unavailable", "mine", "past"]));
    expect(listed.map((c) => c.state)).toEqual(["free", "mine"]);
  });
});
