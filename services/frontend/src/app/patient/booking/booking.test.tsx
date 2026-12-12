import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import type { Appointment, PatientSlot } from "../../../lib/api/schemas";
import { upcoming } from "../../../lib/upcoming";
import { buildWeek } from "../../../lib/week";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {} }) }));
const { WeekGrid } = await import("./WeekGrid");
const { BookingScreen } = await import("./BookingScreen");
const { CalendarLinks } = await import("../../../components/CalendarLinks");

const TZ = "Asia/Jerusalem";
const NOW = new Date("2026-12-09T10:00:00Z"); // Wednesday 12:00 in Israel
const slot = (id: string, start: string): PatientSlot => ({ slot_id: id, start_time: start, end_time: start });
const mine: Appointment = { ...slot("m1", "2026-12-10T08:00:00Z"), status: "booked" }; // Thursday 10:00

const week = buildWeek({
  startDate: "2026-12-06", // Sunday
  timeZone: TZ,
  now: NOW,
  open: [
    slot("free-thu-8", "2026-12-10T06:00:00Z"), // Thursday 08:00
    slot("free-wed-14", "2026-12-09T12:00:00Z"), // Wednesday 14:00
    slot("free-sun-9", "2026-12-06T07:00:00Z"), // Sunday 09:00: already past
  ],
  mine: [mine],
});
const noop = () => {};
const html = renderToStaticMarkup(<WeekGrid week={week} caption="שבוע לדוגמה" selectedIso={null} busy={false} onPick={noop} />);

/** The markup of one day's section. */
const dayHtml = (date: string) => {
  const start = html.indexOf(`<section aria-labelledby="day-${date}"`);
  return html.slice(start, html.indexOf("</section>", start));
};
const buttons = (markup: string) => [...markup.matchAll(/<button[^>]*>/g)].map((m) => m[0]);

describe("the week region", () => {
  it("is one labelled region with a labelled section per day, and no table", () => {
    expect(html).toContain('<section aria-label="שבוע לדוגמה"');
    expect(html.match(/<section aria-labelledby="day-/g)).toHaveLength(7);
    expect(html).not.toContain("<table");
  });

  it("lists the days from Sunday (first, so the right-hand column in RTL) to Saturday", () => {
    const names = [...html.matchAll(/<span class="[^"]*dayName[^"]*">([^<]+)<\/span>/g)].map((m) => m[1]);
    expect(names).toEqual(["יום ראשון", "יום שני", "יום שלישי", "יום רביעי", "יום חמישי", "יום שישי", "יום שבת"]);
  });

  it("shows a date (day and month) in each day header", () => {
    expect(dayHtml("2026-12-09")).toContain("9 בדצמבר");
  });
});

describe("what is listed", () => {
  it("lists only free hours and my own: 2 buttons, no unavailable, booked-by-others or past hour", () => {
    // Free: Wednesday 14:00 and Thursday 08:00. Mine: Thursday 10:00. The past Sunday 09:00 slot is not listed.
    expect(buttons(html)).toHaveLength(3);
  });

  it("shows only the start time on a button, never the range", () => {
    expect(dayHtml("2026-12-10")).toContain(">08:00<");
    expect(html).not.toContain("08:50<");
    expect(html).not.toContain("–");
  });

  it("marks my own with a check; it and a free one are enabled and focusable", () => {
    const thursday = dayHtml("2026-12-10");
    expect(thursday).toMatch(/>10:00 ✓</);
    const [free, own] = buttons(thursday);
    expect(free).not.toContain("disabled");
    expect(own).not.toContain("disabled");
    expect(own).not.toContain("tabindex");
  });

  it("disables my own appointment once it has ended", () => {
    const over = buildWeek({ startDate: "2026-12-06", timeZone: TZ, now: NOW, open: [], mine: [{ ...mine, ...slot("old", "2026-12-07T08:00:00Z") }] });
    const markup = renderToStaticMarkup(<WeekGrid week={over} caption="x" selectedIso={null} busy={false} onPick={noop} />);
    expect(buttons(markup)).toHaveLength(1);
    expect(buttons(markup)[0]).toContain("disabled");
  });

  it("does not list a past hour even if the service returned a slot for it", () => {
    expect(dayHtml("2026-12-06")).not.toContain("<button");
  });

  it("renders each time as an isolated left-to-right run", () => {
    expect(dayHtml("2026-12-10")).toContain('<span class="ltr">08:00</span>');
  });
});

describe("the day badges", () => {
  const badge = (date: string) => dayHtml(date).match(/<span class="[^"]*badge[^"]*">([^<]+)<\/span>/)?.[1];

  it("says פנוי on a day with a free hour", () => {
    expect(badge("2026-12-09")).toBe("פנוי");
    expect(badge("2026-12-10")).toBe("פנוי");
  });

  it("says אין שעות on an active day with none left", () => {
    expect(badge("2026-12-09")).not.toBe("אין שעות");
    const empty = buildWeek({ startDate: "2026-12-13", timeZone: TZ, now: NOW, open: [], mine: [] });
    const markup = renderToStaticMarkup(<WeekGrid week={empty} caption="x" selectedIso={null} busy={false} onPick={noop} />);
    expect(markup.match(/>אין שעות</g)).toHaveLength(5);
    expect(markup.match(/אין שעות פנויות/g)).toHaveLength(5);
  });

  it("says יש לך תור on a day with only my own appointment", () => {
    const only = buildWeek({ startDate: "2026-12-06", timeZone: TZ, now: NOW, open: [], mine: [mine] });
    const markup = renderToStaticMarkup(<WeekGrid week={only} caption="x" selectedIso={null} busy={false} onPick={noop} />);
    const start = markup.indexOf('<section aria-labelledby="day-2026-12-10"');
    const thursday = markup.slice(start, markup.indexOf("</section>", start));
    expect(thursday).toContain(">יש לך תור<");
    expect(thursday).not.toContain("אין שעות");
  });

  it("says עבר when the whole day is past", () => {
    expect(badge("2026-12-07")).toBe("עבר"); // Monday
    expect(badge("2026-12-06")).toBe("עבר"); // Sunday, even with a returned slot
  });

  it("says אין שעות, not עבר, for today when later hours have none", () => {
    const today = buildWeek({ startDate: "2026-12-06", timeZone: TZ, now: new Date("2026-12-09T07:30:00Z"), open: [], mine: [] });
    const markup = renderToStaticMarkup(<WeekGrid week={today} caption="x" selectedIso={null} busy={false} onPick={noop} />);
    const start = markup.indexOf('<section aria-labelledby="day-2026-12-09"');
    expect(markup.slice(start, markup.indexOf("</section>", start))).toContain(">אין שעות<");
  });

  it("says לא פעיל on Friday and Saturday", () => {
    expect(badge("2026-12-11")).toBe("לא פעיל");
    expect(badge("2026-12-12")).toBe("לא פעיל");
  });

  it("keeps the empty text for a day with nothing free", () => {
    expect(dayHtml("2026-12-08")).toContain("אין שעות פנויות");
  });
});

describe("Friday and Saturday", () => {
  it("show the dashed empty box אין תורים and no buttons", () => {
    for (const date of ["2026-12-11", "2026-12-12"]) {
      expect(dayHtml(date)).toMatch(/<p class="[^"]*closed[^"]*">אין תורים<\/p>/);
      expect(dayHtml(date)).not.toContain("<button");
    }
  });
});

describe("accessible names", () => {
  it("give the day, date, time range and state", () => {
    expect(html).toContain('aria-label="יום חמישי, 10 בדצמבר, 08:00 עד 08:50, פנוי"');
    expect(html).toContain('aria-label="יום רביעי, 9 בדצמבר, 14:00 עד 14:50, פנוי"');
    expect(html).toContain('aria-label="יום חמישי, 10 בדצמבר, 10:00 עד 10:50, התור שלי"');
  });

  it("name every button", () => {
    for (const button of buttons(html)) expect(button).toMatch(/aria-label="[^"]+, \d\d:00 עד \d\d:50, (פנוי|התור שלי)"/);
  });
});

describe("the legend", () => {
  it("explains free, mine and that a missing hour is not available", () => {
    expect(html).toContain("שעה פנויה");
    expect(html).toContain("התור שלי");
    expect(html).toContain("שעה שלא מופיעה אינה זמינה");
  });

  it("starts with the visible label מקרא, which names the list", () => {
    expect(html).toMatch(/<p id="legend-title"[^>]*>מקרא<\/p><ul aria-labelledby="legend-title">/);
  });

  it("uses no left or right in the class names it renders", () => {
    expect(html).not.toMatch(/class="[^"]*\b(left|right)\b/);
  });
});

describe("the booking screen", () => {
  const screen = renderToStaticMarkup(<BookingScreen week={week} caption="x" timeZone={TZ} therapistName="ד״ר דנה דמו" />);

  it("has an aria-live region, and no confirmation panel before a cell is picked", () => {
    expect(screen).toContain('aria-live="polite"');
    expect(screen).not.toContain("אישור קביעת תור");
    expect(screen).not.toContain("קביעת התור");
  });
});

describe("calendar links", () => {
  it("offer Google Calendar with the calendar-plus icon before the text, and no .ics download", () => {
    const links = renderToStaticMarkup(
      <CalendarLinks event={{ slotId: "s", startIso: "2026-12-10T07:00:00Z", endIso: "2026-12-10T07:50:00Z", therapistName: null }} />,
    );
    expect(links).toContain("הוסף ליומן Google");
    expect(links).toContain("https://calendar.google.com/calendar/render?");
    expect(links).toContain('target="_blank"');
    expect(links).toContain("noopener");
    expect(links.indexOf('aria-hidden="true"')).toBeLessThan(links.indexOf("הוסף ליומן Google"));
    expect(links).toContain('d="M19 16v6"');
    for (const gone of ["download=", "הורדה כקובץ", ".ics"]) expect(links).not.toContain(gone);
  });
});

describe("upcoming appointments", () => {
  const a = (id: string, start: string, end: string, status: Appointment["status"]): Appointment => ({
    slot_id: id,
    start_time: start,
    end_time: end,
    status,
  });

  it("keeps booked appointments that have not ended, earliest first", () => {
    const list = upcoming(
      [
        a("later", "2026-12-11T07:00:00Z", "2026-12-11T07:50:00Z", "booked"),
        a("cancelled", "2026-12-10T07:00:00Z", "2026-12-10T07:50:00Z", "cancelled"),
        a("over", "2026-12-08T07:00:00Z", "2026-12-08T07:50:00Z", "booked"),
        a("soon", "2026-12-10T07:00:00Z", "2026-12-10T07:50:00Z", "booked"),
      ],
      NOW,
    );
    expect(list.map((x) => x.slot_id)).toEqual(["soon", "later"]);
  });
});
