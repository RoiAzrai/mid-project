import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { fullWeekDates, type GridCell, type GridDay, weekDates } from "../lib/grid";
import { gridCellName, OffGridNote, ScheduleGrid } from "./ScheduleGrid";

const cell = (hour: number, over: Partial<GridCell> = {}): GridCell => ({
  hour,
  state: "empty",
  startText: `${String(hour).padStart(2, "0")}:00`,
  endText: `${String(hour).padStart(2, "0")}:50`,
  slotId: null,
  hidden: false,
  patientId: null,
  name: null,
  past: false,
  upcoming: true,
  ...over,
});
const booked = (hour: number, over: Partial<GridCell> = {}) =>
  cell(hour, { state: "booked", name: "נועה דמו", patientId: "patient-1", slotId: "s", ...over });
const day = (date: string, cells: GridCell[] = [cell(8)]): GridDay => ({ date, weekday: 0, cells });
const render = (days: GridDay[]) => renderToStaticMarkup(<ScheduleGrid days={days} caption="פגישות השבוע" />);

describe("ScheduleGrid", () => {
  it("shows no patient avatar on appointment rows, even for a booked patient", () => {
    const html = render([day("2026-12-07", [booked(8, { name: "נועה דמו" }), cell(9)])]);
    expect(html).toContain("נועה דמו");
    expect(html).not.toContain('role="img"');
    expect(html).not.toMatch(/aria-label="מטופל/);
  });

  it("has one column per day given: one for a day view, five for a week, Sunday first", () => {
    expect(render([day("2026-12-07")])).toContain("--days:1");
    const html = render(weekDates("2026-12-06").map((date) => day(date)));
    expect(html).toContain("--days:5");
    expect(html.match(/<h2/g)).toHaveLength(5);
    expect(html.indexOf("יום ראשון")).toBeLessThan(html.indexOf("יום חמישי"));
    expect(html).toContain('<section aria-label="פגישות השבוע"');
  });

  it("uses the compact rows only for a single day", () => {
    expect(render([day("2026-12-07")])).toMatch(/<section aria-label="[^"]*" class="[^"]*single/);
    expect(render(weekDates("2026-12-06").map((date) => day(date)))).not.toContain("single");
  });

  it("has a fixed hour axis from 08:00 to 17:00, left to right", () => {
    const html = render([day("2026-12-07")]);
    for (const hour of ["08", "12", "16", "17"]) expect(html).toMatch(new RegExp(`<bdi dir="ltr"[^>]*>${hour}:00</bdi>`));
    expect(html).not.toContain(">07:00<");
    expect(html).not.toContain(">18:00<");
  });

  // Named: a planned appointment shows no status badge; its name for screen readers still says it is planned.
  it("shows an appointment: time left to right, name and a link to the patient, with no planned badge", () => {
    const html = render([day("2026-12-07", [booked(9)])]);
    expect(html).toMatch(/<bdi dir="ltr"[^>]*>09:00–09:50<\/bdi>/);
    expect(html).toContain("נועה דמו");
    expect(html).not.toMatch(/>מתוכנן</);
    expect(html).not.toContain("compact");
    expect(html).not.toContain("התקיים");
    expect(html).toContain('href="/therapist/patients/patient-1"');
    expect(html).toContain('aria-label="יום שני, 7 בדצמבר, 09:00 עד 09:50, מתוכנן, נועה דמו"');
  });

  it("does not link an appointment whose patient is unknown, and still names the cell", () => {
    const html = render([day("2026-12-07", [booked(9, { patientId: null })])]);
    expect(html).not.toContain("<a ");
    expect(html).toContain('<span class="visually-hidden">יום שני, 7 בדצמבר, 09:00 עד 09:50, מתוכנן, נועה דמו</span>');
  });

  it("marks an ended appointment as past, in its style and in its name", () => {
    const html = render([day("2026-12-07", [booked(9, { past: true })])]);
    expect(html).toMatch(/<a [^>]*class="[^"]*past/);
    expect(html).toContain("מתוכנן, עבר, נועה דמו");
    expect(render([day("2026-12-07", [booked(9)])])).not.toMatch(/class="[^"]*past/);
  });

  it("shows an open slot as bookable, with no link", () => {
    const html = render([day("2026-12-07", [cell(10, { state: "open", slotId: "s" })])]);
    expect(html).toMatch(/<bdi dir="ltr"[^>]*>10:00–10:50<\/bdi>/);
    expect(html).toContain("פנוי להזמנה");
    expect(html).not.toContain("<a ");
  });

  it("draws nothing visible for an empty or hidden hour, but names it", () => {
    const html = render([day("2026-12-07", [cell(11, { hidden: true, slotId: "s" })])]);
    expect(html).toContain('<span class="visually-hidden">יום שני, 7 בדצמבר, 11:00 עד 11:50, אין פגישה ואין שעה פתוחה</span>');
    expect(html).not.toContain("מוסתר");
    expect(html).not.toContain("11:00–11:50");
  });

  it("says a day has nothing only when it has nothing", () => {
    const nothing = "אין פגישות או שעות פתוחות";
    expect(render([day("2026-12-07")])).toContain(nothing);
    expect(render([day("2026-12-07", [cell(8), booked(9)])])).not.toContain(nothing);
  });

  it('has a legend titled "מקרא" with the three states', () => {
    const legend = render([day("2026-12-07")]).split('id="schedule-legend"')[1];
    expect(legend).toContain("מקרא");
    expect(legend.match(/<li/g)).toHaveLength(3);
    for (const text of ["פגישה", "פנוי להזמנה", "אין פגישה ואין שעה פתוחה"]) expect(legend).toContain(text);
    expect(legend).not.toContain("מתוכנן");
  });

  it("offers the editor's action under each cell only when it is given one", () => {
    const days = [day("2026-12-07", [cell(8), booked(9)])];
    const html = renderToStaticMarkup(
      <ScheduleGrid days={days} caption="c" renderAction={(_, c) => (c.state === "empty" ? <button>פתיחה</button> : null)} />,
    );
    expect(html.match(/<button/g)).toHaveLength(1);
    expect(render(days)).not.toContain("<button");
  });

  const edit = (cells: GridCell[]) =>
    renderToStaticMarkup(
      <ScheduleGrid days={[day("2026-12-07", cells)]} caption="c" renderAction={(_, c) => (c.upcoming && c.state !== "booked" ? <button>x</button> : null)} />,
    );

  it("shows a hidden slot to the editor: its time, the word and its name", () => {
    const html = edit([cell(11, { hidden: true, slotId: "s" })]);
    expect(html).toMatch(/<bdi dir="ltr"[^>]*>11:00–11:50<\/bdi>/);
    expect(html).toMatch(/class="[^"]*hidden[^"]*"/);
    expect(html).toContain('<span class="visually-hidden">יום שני, 7 בדצמבר, 11:00 עד 11:50, מוסתר</span>');
    expect(html).toContain('data-state="hidden"');
  });

  it('adds "מוסתר" to the editor\'s legend', () => {
    const legend = edit([cell(8)]).split('id="schedule-legend"')[1];
    expect(legend.match(/<li/g)).toHaveLength(4);
    expect(legend).toContain("מוסתר");
  });

  // A narrow screen does not draw the cells with this class.
  it("keeps an empty hour with an action drawn on a narrow screen, and not one without", () => {
    expect(edit([cell(8)])).not.toMatch(/<li[^>]*class="[^"]*emptyCell/);
    expect(edit([cell(8)])).not.toContain("אין פגישות או שעות פתוחות");
    expect(edit([cell(8, { upcoming: false })])).toMatch(/<li[^>]*class="[^"]*emptyCell/);
    expect(edit([cell(8, { upcoming: false })])).toContain("אין פגישות או שעות פתוחות");
  });

  it("names a cell by day, date, time range and state", () => {
    expect(gridCellName({ date: "2026-12-10" }, cell(16, { state: "open" }))).toBe(
      "יום חמישי, 10 בדצמבר, 16:00 עד 16:50, פנוי להזמנה",
    );
  });
});

describe("ScheduleGrid, a whole week and today", () => {
  const week = fullWeekDates("2026-12-06").map((date) => day(date));
  const html = (today?: string) => renderToStaticMarkup(<ScheduleGrid days={week} caption="פגישות השבוע" today={today} />);

  it("draws seven columns, Sunday to Saturday, and the narrow-screen class for them", () => {
    const out = html();
    expect(out).toContain("--days:7");
    expect([...out.matchAll(/<h2 id="grid-([\d-]+)"/g)].map((m) => m[1])).toEqual(week.map((d) => d.date));
    expect(out).toMatch(/class="[^"]*seven/);
  });

  it("marks only the given date: aria-current on its header, one dot, one tinted column", () => {
    const out = html("2026-12-09");
    expect(out.match(/aria-current="date"/g)).toHaveLength(1);
    expect(out).toMatch(/<h2 id="grid-2026-12-09"[^>]*aria-current="date"/);
    expect(out.match(/_dot_/g)).toHaveLength(1);
    expect(out.match(/<section[^>]*_today_/g)).toHaveLength(1);
  });

  it("marks nothing without a date, or when the date is not in the shown week", () => {
    for (const out of [html(), html("2026-12-20")]) {
      expect(out).not.toContain("aria-current");
      expect(out).not.toMatch(/_dot_|_today_/);
    }
  });

  it("keeps five columns, without the seven-day class, for the week the editor draws", () => {
    const out = renderToStaticMarkup(<ScheduleGrid days={weekDates("2026-12-06").map((date) => day(date))} caption="x" />);
    expect(out).toContain("--days:5");
    expect(out).not.toMatch(/class="[^"]*seven/);
  });
});

describe("OffGridNote", () => {
  it("renders nothing for an empty list", () => {
    expect(renderToStaticMarkup(<OffGridNote appointments={[]} />)).toBe("");
  });

  it("lists weekday, date, time range left to right and the name under its title", () => {
    const item = { slotId: "s", date: "2026-12-07", startText: "09:30", endText: "10:20", name: "נועה דמו" };
    const html = renderToStaticMarkup(<OffGridNote appointments={[item]} />);
    expect(html).toContain("פגישות מחוץ לשעות הטבלה");
    expect(html).toContain("יום שני, 7 בדצמבר");
    expect(html).toMatch(/<bdi dir="ltr"[^>]*>09:30–10:20<\/bdi>/);
    expect(html).toContain("נועה דמו");
  });
});
