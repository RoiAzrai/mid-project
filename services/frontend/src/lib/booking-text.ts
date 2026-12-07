// Hebrew text for the booking screens: day and time labels, and the messages for failed writes.
// A message never holds a response body, an id or a service name.
import type { ApiErrorKind } from "./api/client";
import { messageFor } from "./messages.he";
import type { Cell, Day } from "./week";

export const BOOKING_MESSAGES = {
  taken: "השעה נתפסה, בחר שעה אחרת",
  unavailable: "השעה אינה זמינה",
  cancelForbidden: "אין לך הרשאה לבטל את התור הזה.",
  cancelNothing: "לא ניתן לבטל את התור. הנתונים עודכנו.",
  generic: "אירעה שגיאה. נסו שוב.",
} as const;

/** Booking: 409 the slot was taken, 404 it is not there (or not published). Anything else: a fixed Hebrew text. */
export function bookingErrorMessage(kind: ApiErrorKind): string {
  if (kind === "conflict") return BOOKING_MESSAGES.taken;
  if (kind === "not-found") return BOOKING_MESSAGES.unavailable;
  return BOOKING_MESSAGES.generic;
}

/** Cancelling: 403 another patient's slot, 409 nothing to cancel. */
export function cancelErrorMessage(kind: ApiErrorKind): string {
  return messageFor(kind, {
    forbidden: BOOKING_MESSAGES.cancelForbidden,
    conflict: BOOKING_MESSAGES.cancelNothing,
    "not-found": BOOKING_MESSAGES.cancelNothing,
    "invalid-input": BOOKING_MESSAGES.generic,
    failed: BOOKING_MESSAGES.generic,
    timeout: BOOKING_MESSAGES.generic,
    unavailable: BOOKING_MESSAGES.generic,
    "bad-response": BOOKING_MESSAGES.generic,
  });
}

const dayFormat = (timeZone: string, extra: Intl.DateTimeFormatOptions) =>
  new Intl.DateTimeFormat("he-IL", { timeZone, ...extra });

/** "יום חמישי" for a calendar date (no zone involved). */
export function weekdayName(date: string): string {
  return dayFormat("UTC", { weekday: "long" }).format(new Date(`${date}T12:00:00Z`));
}

/** "10 בדצמבר" */
export function dayMonth(date: string): string {
  return dayFormat("UTC", { day: "numeric", month: "long" }).format(new Date(`${date}T12:00:00Z`));
}

/** "6 בדצמבר – 12 בדצמבר 2026" for the week header. */
export function weekRangeText(startDate: string, endDate: string): string {
  return dayFormat("UTC", { day: "numeric", month: "long", year: "numeric" }).formatRange(
    new Date(`${startDate}T12:00:00Z`),
    new Date(`${endDate}T12:00:00Z`),
  );
}

/** The day, date and time range of an appointment, in the app zone. */
export function appointmentWhen(startIso: string, endIso: string, timeZone: string) {
  const time = (iso: string) => dayFormat(timeZone, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(iso));
  return {
    day: dayFormat(timeZone, { weekday: "long", day: "numeric", month: "long" }).format(new Date(startIso)),
    range: `${time(startIso)}–${time(endIso)}`,
  };
}

const STATE_TEXT = { free: "פנוי", unavailable: "לא זמין", mine: "התור שלי", past: "עבר" } as const;
export const stateText = (state: Cell["state"]) => STATE_TEXT[state];

/** The full accessible name of a time button: day, date, time range and state. */
export function cellName(day: Pick<Day, "date">, cell: Cell): string {
  return `${weekdayName(day.date)}, ${dayMonth(day.date)}, ${cell.startText} עד ${cell.endText}, ${STATE_TEXT[cell.state]}`;
}

export type DayStatus = "free" | "mine" | "none" | "past" | "inactive";
const DAY_STATUS_TEXT: Record<DayStatus, string> = { free: "פנוי", mine: "יש לך תור", none: "אין שעות", past: "עבר", inactive: "לא פעיל" };

/** The badge in a day's header. Free wins over past; with nothing free, my coming appointment wins over "none". */
export function dayStatus(day: Day): DayStatus {
  if (!day.active) return "inactive";
  if (day.cells.some((cell) => cell.state === "free")) return "free";
  if (day.past) return "past";
  return day.cells.some((cell) => cell.state === "mine" && cell.slotId) ? "mine" : "none";
}
export const dayStatusText = (status: DayStatus) => DAY_STATUS_TEXT[status];

/** Only a free hour and the patient's own are listed. Everything else is simply not there. */
export const listedCells = (day: Day): Cell[] => day.cells.filter((cell) => cell.state === "free" || cell.state === "mine");

/** The sentence in the confirmation panel. */
export function confirmText(day: Pick<Day, "date">, cell: Cell): string {
  return `לקבוע תור ביום ${weekdayName(day.date).replace(/^יום /, "")} בתאריך ${dayMonth(day.date)} בשעה ${cell.startText}?`;
}
