// The booking grid's model (S2): which week, which cells, which state. Pure functions: the screen
// passes in "now" and the zone, so everything here is tested with fixed times, including a DST week.
// Weekdays and hours are read with Intl in the app zone, never with the server's own zone.
import type { Appointment, PatientSlot } from "./api/schemas";
import { zonedToIso } from "./time";

/** Sunday to Saturday: 0 is Sunday. */
export const ACTIVE_WEEKDAYS = [0, 1, 2, 3, 4] as const; // Sunday to Thursday
/** The therapist's weekly summary shows the whole week, so a Friday or Saturday appointment has a column. */
export const FULL_WEEKDAYS = [0, 1, 2, 3, 4, 5, 6] as const;
export const FIRST_HOUR = 8;
export const LAST_HOUR = 16;
export const GRID_HOURS = Array.from({ length: LAST_HOUR - FIRST_HOUR + 1 }, (_, index) => FIRST_HOUR + index); // 08..16: nine
const SLOT_MINUTES = 50; // display only: a cell reads 08:00-08:50. The service decides the real length.
const MAX_WEEK_OFFSET = 104; // input sanity for ?week=, about two years
const MINUTE_MS = 60_000;

export type CellState = "free" | "unavailable" | "mine" | "past";

export type Cell = {
  hour: number;
  state: CellState;
  slotId: string | null;
  /** "08:00" and "08:50" */
  startText: string;
  endText: string;
  /** The start as an ISO instant, for the booking panel and the calendar links. */
  startIso: string | null;
};

/** past: an active day on which every hour has already started. */
export type Day = { date: string; weekday: number; active: boolean; past: boolean; cells: Cell[] };
export type Week = { startDate: string; endDate: string; days: Day[] };

const pad = (value: number) => String(value).padStart(2, "0");

function utcDate(date: string): Date {
  const [year, month, day] = date.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day));
}

function dateText(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

/** "2026-12-06" plus 3 days is "2026-12-09". Calendar arithmetic only: no zone, so no DST. */
export function addDays(date: string, days: number): string {
  return dateText(utcDate(date).getTime() + days * 86_400_000);
}

export function weekdayOf(date: string): number {
  return utcDate(date).getUTCDay();
}

/** The date, weekday-free clock and hour of an instant, in the zone. */
export function zonedParts(iso: string, timeZone: string): { date: string; hour: number; minute: number } | null {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return null;
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).formatToParts(new Date(ms));
  const get = (type: string) => Number(parts.find((part) => part.type === type)?.value);
  return { date: `${get("year")}-${pad(get("month"))}-${pad(get("day"))}`, hour: get("hour"), minute: get("minute") };
}

/** The Sunday of the week that contains "now" in the zone, plus a number of weeks. */
export function weekStart(now: Date, timeZone: string, weekOffset = 0): string {
  const today = zonedParts(now.toISOString(), timeZone)!.date;
  return addDays(today, -weekdayOf(today) + 7 * weekOffset);
}

/** The ?week= value: a whole number of weeks from this one, never before it. */
export function parseWeekOffset(value: string | string[] | undefined): number {
  if (typeof value !== "string" || !/^\d{1,3}$/.test(value)) return 0;
  return Math.min(Number(value), MAX_WEEK_OFFSET);
}

/** The service's from and to: ISO 8601 with offsets, from Sunday 00:00 to the next Sunday 00:00 (zone time). */
export function weekRange(startDate: string, timeZone: string): { from: string; to: string } {
  const at = (date: string) => zonedToIso(date, "00:00", timeZone) ?? zonedToIso(date, "01:00", timeZone)!;
  return { from: at(startDate), to: at(addDays(startDate, 7)) };
}

/**
 * The grid cell a slot start belongs to, or null if it is ignored. A slot that does not start on the
 * full hour, or is outside Sunday to Thursday 08:00 to 16:00, is ignored: the screen shows only
 * the schedule the clinic publishes, so a stray slot never becomes a button the table cannot place.
 */
export function slotCell(
  startIso: string,
  timeZone: string,
  weekdays: readonly number[] = ACTIVE_WEEKDAYS,
): { date: string; hour: number } | null {
  const ms = Date.parse(startIso);
  const parts = zonedParts(startIso, timeZone);
  if (!parts || ms % MINUTE_MS !== 0 || parts.minute !== 0) return null;
  if (!weekdays.includes(weekdayOf(parts.date))) return null;
  if (parts.hour < FIRST_HOUR || parts.hour > LAST_HOUR) return null;
  return { date: parts.date, hour: parts.hour };
}

const key = (date: string, hour: number) => `${date}T${pad(hour)}`;

function indexByCell<T extends { start_time: string }>(items: T[], timeZone: string): Map<string, T> {
  const map = new Map<string, T>();
  for (const item of items) {
    const cell = slotCell(item.start_time, timeZone);
    if (cell) map.set(key(cell.date, cell.hour), item);
  }
  return map;
}

type Input = { startDate: string; timeZone: string; now: Date; open: PatientSlot[]; mine: Appointment[] };

/** Mine wins over past, past over free: only a free, future cell is a button. */
export function buildWeek({ startDate, timeZone, now, open, mine }: Input): Week {
  const openByCell = indexByCell(open, timeZone);
  const mineByCell = indexByCell(
    mine.filter((appointment) => appointment.status === "booked"),
    timeZone,
  );

  const days: Day[] = Array.from({ length: 7 }, (_, index) => {
    const date = addDays(startDate, index);
    const weekday = weekdayOf(date);
    const active = (ACTIVE_WEEKDAYS as readonly number[]).includes(weekday);
    const cells: Cell[] = active
      ? GRID_HOURS.map((hour) => {
          const startIso = zonedToIso(date, `${pad(hour)}:00`, timeZone);
          const isPast = startIso === null || Date.parse(startIso) <= now.getTime();
          const slot = openByCell.get(key(date, hour));
          const own = mineByCell.get(key(date, hour));
          const state: CellState = own
            ? "mine"
            : isPast
              ? "past"
              : slot
                ? "free"
                : "unavailable";
          return {
            hour,
            state,
            // Only a cell that can be acted on has an id: free to book, or mine and not yet ended to cancel.
            slotId: state === "free" ? slot!.slot_id : own && Date.parse(own.end_time) > now.getTime() ? own.slot_id : null,
            startText: `${pad(hour)}:00`,
            endText: `${pad(hour)}:${pad(SLOT_MINUTES)}`,
            startIso,
          };
        })
      : [];
    const past = active && cells.every((cell) => cell.startIso === null || Date.parse(cell.startIso) <= now.getTime());
    return { date, weekday, active, past, cells };
  });
  return { startDate, endDate: days[6].date, days };
}
