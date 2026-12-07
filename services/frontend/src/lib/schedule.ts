// The therapist's weekly summary (S4): which bookings are listed, on which day, under which name.
// Pure functions. A booking is only "scheduled": the system does not record who attended.
import type { Patient, Slot } from "./api/schemas";
import { ACTIVE_WEEKDAYS, addDays, zonedParts } from "./week";

export const SCHEDULED_LABEL = "מתוכנן";
export const UNKNOWN_PATIENT = "מטופל/ת לא מזוהה/ת";

export type ScheduleRow = { id: string; time: string; name: string };
export type ScheduleDay = { date: string; rows: ScheduleRow[] };

type Input = { startDate: string; timeZone: string; slots: Slot[]; patients: Patient[] };

const pad = (value: number) => String(value).padStart(2, "0");

/**
 * Sunday to Thursday of the week that starts at startDate, days with bookings only. Only a booked
 * slot is listed: a withdrawn one keeps its patient_id, so the status alone decides.
 */
export function buildSchedule({ startDate, timeZone, slots, patients }: Input): ScheduleDay[] {
  const names = new Map(patients.map((patient) => [patient.patient_id, patient.display_name]));
  const booked = slots
    .filter((slot) => slot.status === "booked")
    .sort((a, b) => Date.parse(a.start_time) - Date.parse(b.start_time))
    .map((slot) => {
      const start = zonedParts(slot.start_time, timeZone)!;
      const end = zonedParts(slot.end_time, timeZone)!;
      const clock = (at: { hour: number; minute: number }) => `${pad(at.hour)}:${pad(at.minute)}`;
      return {
        date: start.date,
        row: {
          id: slot.slot_id,
          time: `${clock(start)}–${clock(end)}`,
          name: names.get(slot.patient_id ?? "") ?? UNKNOWN_PATIENT,
        },
      };
    });

  // ACTIVE_WEEKDAYS counts from Sunday, which is also the first day of the week.
  return ACTIVE_WEEKDAYS.map((offset) => {
    const date = addDays(startDate, offset);
    return { date, rows: booked.filter((item) => item.date === date).map((item) => item.row) };
  }).filter((day) => day.rows.length > 0);
}
