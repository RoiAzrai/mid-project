import type { Appointment } from "./api/schemas";

/** My booked appointments that have not ended, earliest first. A cancelled one is not shown. */
export function upcoming(appointments: Appointment[], now: Date): Appointment[] {
  return appointments
    .filter((appointment) => appointment.status === "booked" && Date.parse(appointment.end_time) > now.getTime())
    .sort((a, b) => Date.parse(a.start_time) - Date.parse(b.start_time));
}
