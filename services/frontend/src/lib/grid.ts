// The therapist's schedule grid: which hour holds an appointment, an open slot or nothing.
// Pure functions. A booking is only "scheduled": the system does not record who attended.
import type { Patient, Slot } from "./api/schemas";
import { zonedToIso } from "./time";
import { ACTIVE_WEEKDAYS, addDays, FULL_WEEKDAYS, GRID_HOURS, slotCell, weekdayOf, zonedParts } from "./week";

export const SCHEDULED_LABEL = "מתוכנן";
export const OPEN_LABEL = "פנוי להזמנה";
export const UNKNOWN_PATIENT = "מטופל/ת לא מזוהה/ת";

export type GridState = "booked" | "open" | "empty";

export type GridCell = {
  hour: number;
  state: GridState;
  startText: string;
  endText: string;
  /** Set when there is a slot to link or act on. */
  slotId: string | null;
  /** A free, unpublished, future slot: empty in the views, for the availability editor. */
  hidden: boolean;
  /** Only a patient in the therapist's list, so a link never leads to a missing page. */
  patientId: string | null;
  name: string | null;
  /** An appointment that has ended. */
  past: boolean;
  /** The hour has not started yet: only then may the availability editor change it. */
  upcoming: boolean;
};

export type GridDay = { date: string; weekday: number; cells: GridCell[] };

type Input = {
  dates: string[];
  timeZone: string;
  now: Date;
  slots: Slot[];
  patients: Patient[];
  /** Which weekdays have a column. Sunday to Thursday unless the screen shows the whole week. */
  weekdays?: readonly number[];
};

const pad = (value: number) => String(value).padStart(2, "0");

export type OffGridAppointment = { slotId: string; date: string; startText: string; endText: string; name: string };

/** Sunday to Thursday of the week that starts at startDate. */
export const weekDates = (startDate: string): string[] => ACTIVE_WEEKDAYS.map((offset) => addDays(startDate, offset));

/** Sunday to Saturday of the week that starts at startDate. */
export const fullWeekDates = (startDate: string): string[] => FULL_WEEKDAYS.map((offset) => addDays(startDate, offset));

/** The zone's clock time of an instant: "09:30". */
function clockIn(iso: string, timeZone: string): string {
  const at = zonedParts(iso, timeZone)!;
  return `${pad(at.hour)}:${pad(at.minute)}`;
}

/**
 * The week's booked slots (Sunday to Saturday) that the grid has no cell for: not on the hour, outside
 * 08:00 to 16:00, or on a day it does not draw. By time. Without this list they would be invisible.
 */
export function offGridAppointments({
  startDate,
  timeZone,
  slots,
  patients,
  weekdays,
}: { startDate: string } & Pick<Input, "timeZone" | "slots" | "patients" | "weekdays">): OffGridAppointment[] {
  const names = new Map(patients.map((patient) => [patient.patient_id, patient.display_name]));
  const end = addDays(startDate, 7);
  return slots
    .filter((slot) => slot.status === "booked" && slotCell(slot.start_time, timeZone, weekdays) === null)
    .sort((a, b) => Date.parse(a.start_time) - Date.parse(b.start_time))
    .map((slot) => ({
      slotId: slot.slot_id,
      date: zonedParts(slot.start_time, timeZone)!.date,
      startText: clockIn(slot.start_time, timeZone),
      endText: clockIn(slot.end_time, timeZone),
      name: names.get(slot.patient_id ?? "") ?? UNKNOWN_PATIENT,
    }))
    .filter((item) => item.date >= startDate && item.date < end);
}

/** A cancelled slot never counts, although it keeps its patient_id. A booking wins over a free slot. */
export function buildScheduleGrid({ dates, timeZone, now, slots, patients, weekdays }: Input): GridDay[] {
  const names = new Map(patients.map((patient) => [patient.patient_id, patient.display_name]));
  const byCell = new Map<string, Slot>();
  for (const slot of slots) {
    const cell = slot.status === "cancelled" ? null : slotCell(slot.start_time, timeZone, weekdays);
    if (!cell) continue;
    const key = `${cell.date}T${cell.hour}`;
    if (byCell.get(key)?.status !== "booked") byCell.set(key, slot);
  }

  return dates.map((date) => ({
    date,
    weekday: weekdayOf(date),
    cells: GRID_HOURS.map((hour): GridCell => {
      const start = zonedToIso(date, `${pad(hour)}:00`, timeZone);
      const empty: GridCell = {
        hour,
        state: "empty",
        startText: `${pad(hour)}:00`,
        endText: `${pad(hour)}:50`,
        slotId: null,
        hidden: false,
        patientId: null,
        name: null,
        past: false,
        upcoming: start !== null && Date.parse(start) > now.getTime(),
      };
      const slot = byCell.get(`${date}T${hour}`);
      if (!slot) return empty;
      if (slot.status === "booked") {
        const id = slot.patient_id ?? "";
        return {
          ...empty,
          state: "booked",
          endText: clockIn(slot.end_time, timeZone),
          slotId: slot.slot_id,
          patientId: names.has(id) ? id : null,
          name: names.get(id) ?? UNKNOWN_PATIENT,
          past: Date.parse(slot.end_time) <= now.getTime(),
        };
      }
      // A free slot that has started can no longer be booked or changed.
      if (!empty.upcoming) return empty;
      return slot.published
        ? { ...empty, state: "open", endText: clockIn(slot.end_time, timeZone), slotId: slot.slot_id }
        : { ...empty, hidden: true, slotId: slot.slot_id };
    }),
  }));
}

export type CellAction = "open" | "hide" | "publish" | "cancel";

/** What the availability editor offers. Never anything on a booked or a started hour. */
export function cellActions(cell: GridCell): CellAction[] {
  if (cell.state === "booked" || !cell.upcoming) return [];
  if (cell.state === "open") return ["hide", "cancel"];
  return cell.hidden ? ["publish", "cancel"] : ["open"];
}

export type FocusTarget = { date: string; hour: number; action: CellAction };

/**
 * The control that takes the keyboard focus after a write: the same one, else the cell's first, else
 * the first of the nearest cell that has one (the same day before another). Null when none has.
 */
export function focusAfter(days: GridDay[], last: FocusTarget): FocusTarget | null {
  const from = days.findIndex((day) => day.date === last.date);
  const [best] = days
    .flatMap((day, index) => day.cells.map((cell) => ({ date: day.date, cell, actions: cellActions(cell), days: Math.abs(index - from) })))
    .filter((item) => item.actions.length > 0)
    // Nearest day, then nearest hour, then the later of two equally near hours.
    .sort((a, b) => a.days - b.days || Math.abs(a.cell.hour - last.hour) - Math.abs(b.cell.hour - last.hour) || b.cell.hour - a.cell.hour);
  if (!best) return null;
  const same = best.date === last.date && best.cell.hour === last.hour && best.actions.includes(last.action);
  return { date: best.date, hour: best.cell.hour, action: same ? last.action : best.actions[0] };
}

export type DayAppointment = {
  slotId: string;
  startIso: string;
  endIso: string;
  startText: string;
  endText: string;
  patientId: string | null;
  name: string;
};

export const isWorkingDay = (date: string): boolean => (ACTIVE_WEEKDAYS as readonly number[]).includes(weekdayOf(date));

/** Every booked slot of the day in the zone, by time, also one the grid cannot place. */
export function todayPatients({
  date,
  timeZone,
  slots,
  patients,
}: { date: string } & Pick<Input, "timeZone" | "slots" | "patients">): DayAppointment[] {
  const names = new Map(patients.map((patient) => [patient.patient_id, patient.display_name]));
  return slots
    .filter((slot) => slot.status === "booked" && zonedParts(slot.start_time, timeZone)?.date === date)
    .sort((a, b) => Date.parse(a.start_time) - Date.parse(b.start_time))
    .map((slot) => {
      const id = slot.patient_id ?? "";
      return {
        slotId: slot.slot_id,
        startIso: slot.start_time,
        endIso: slot.end_time,
        startText: clockIn(slot.start_time, timeZone),
        endText: clockIn(slot.end_time, timeZone),
        patientId: names.has(id) ? id : null,
        name: names.get(id) ?? UNKNOWN_PATIENT,
      };
    });
}

/** The first start and the last end of the appointments, or null when there are none. */
export function dayBounds(appointments: DayAppointment[]): { start: string; end: string } | null {
  if (appointments.length === 0) return null;
  const first = appointments.reduce((a, b) => (Date.parse(b.startIso) < Date.parse(a.startIso) ? b : a));
  const last = appointments.reduce((a, b) => (Date.parse(b.endIso) > Date.parse(a.endIso) ? b : a));
  return { start: first.startText, end: last.endText };
}

export const boundsText = ({ start, end }: { start: string; end: string }): string => `מתחיל ב-${start}, מסיים ב-${end}`;
