// Times are shown and typed in APP_TIME_ZONE and sent to the services as ISO 8601 with an offset.
// Only Intl here: scripts/seed-local.mjs imports this file directly.

const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIME = /^(\d{2}):(\d{2})$/;
const MINUTE_MS = 60_000;

/** The zone's offset from UTC at this moment, in minutes. */
function offsetMinutes(utcMs: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).formatToParts(new Date(utcMs));
  const get = (type: string) => Number(parts.find((part) => part.type === type)?.value);
  const wallMs = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"));
  return Math.round((wallMs - Math.floor(utcMs / MINUTE_MS) * MINUTE_MS) / MINUTE_MS);
}

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

/** "2026-12-10" + "09:00" in the zone, as "2026-12-10T09:00:00+02:00". Null if invalid or skipped by DST. */
export function zonedToIso(date: string, time: string, timeZone: string): string | null {
  const d = DATE.exec(date);
  const t = TIME.exec(time);
  if (!d || !t) return null;
  const [year, month, day, hour, minute] = [d[1], d[2], d[3], t[1], t[2]].map(Number);
  if (hour > 23 || minute > 59) return null;

  const wallMs = Date.UTC(year, month - 1, day, hour, minute);
  const check = new Date(wallMs);
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) return null;

  // Two passes find the offset in force at that wall-clock time.
  const guess = wallMs - offsetMinutes(wallMs, timeZone) * MINUTE_MS;
  const offset = offsetMinutes(guess, timeZone);
  const utcMs = wallMs - offset * MINUTE_MS;
  // A time inside the spring-forward gap does not exist: it reads back as another time.
  if (offsetMinutes(utcMs, timeZone) !== offset) return null;

  const sign = offset < 0 ? "-" : "+";
  const abs = Math.abs(offset);
  return `${date}T${time}:00${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`;
}

/** For screens: "יום ה׳, 10.12, 09:00". */
export function formatDateTime(iso: string, timeZone: string): string {
  return new Intl.DateTimeFormat("he-IL", {
    timeZone,
    weekday: "short",
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(new Date(iso));
}

function utcText(ms: number): string {
  return new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");
}

/** From now until 7 days later: the schedule's default range ("a week ahead", FR7). */
export function weekAhead(now: Date): { from: string; to: string } {
  return { from: utcText(now.getTime()), to: utcText(now.getTime() + 7 * 24 * 60 * MINUTE_MS) };
}

/** For the greeting: "יום ו׳, 6 בדצמבר 2026" (the date only). */
export function formatLongDate(date: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("he-IL", { timeZone, weekday: "long", day: "numeric", month: "long", year: "numeric" }).format(date);
}

/** "יום שלישי, 8 בדצמבר": the weekday and date, without the year. */
export function formatDayAndMonth(date: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("he-IL", { timeZone, weekday: "long", day: "numeric", month: "long" }).format(date);
}

/** "09:41", 24 hours. */
export function formatClock(date: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("he-IL", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(date);
}

/** Between the date and the time on the greeting's clock line. */
export const DATE_TIME_SEPARATOR = " · ";

/** The greeting's clock line, date first: "יום ראשון, 6 בדצמבר 2026 · 09:41". */
export function formatDateAndClock(date: Date, timeZone: string): string {
  return `${formatLongDate(date, timeZone)}${DATE_TIME_SEPARATOR}${formatClock(date, timeZone)}`;
}

/** Milliseconds until the next whole minute, so a clock changes when the minute does. */
export function msUntilNextMinute(nowMs: number): number {
  return MINUTE_MS - (nowMs % MINUTE_MS);
}

// No lookbehind: an older Safari cannot parse it. What stands before the date is kept as the first group. A
// Hebrew prefix may be joined with a hyphen ("ב-2026-12-30"); an id, a file name, a link or a timestamp is no date.
const ISO_DATE_IN_TEXT = /(^|[^\w/.-]|(?:^|[^\w-])-)(\d{4})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])(?![\w/]|[-.:]\w)/g;

/** A text Togepy wrote, for the screen only: "2026-12-30" in it is shown as "30/12/2026". */
export function withLocalDates(text: string): string {
  return text.replace(ISO_DATE_IN_TEXT, "$1$4/$3/$2");
}
