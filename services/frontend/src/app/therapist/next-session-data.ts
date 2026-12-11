// The next booked appointment for the home card. Read on the server; the name goes only to the page.
import { listSlots } from "../../lib/api/appointments";
import { ApiError } from "../../lib/api/client";
import { getBrief } from "../../lib/api/records";
import type { Patient } from "../../lib/api/schemas";
import { isPatientId } from "../../lib/therapist-text";
import { formatClock, formatDayAndMonth } from "../../lib/time";

export type NextSessionCardData = { patientId: string; name: string; day: string; time: string; hasBrief: boolean };

/** Anything but a 401 is "no card": the rest of the home is still shown. */
const orNull = (error: unknown) => {
  if (error instanceof ApiError && error.kind !== "unauthorized") return null;
  throw error;
};

export async function loadNextSession(
  token: string,
  patients: Patient[],
  now: Date,
  timeZone: string,
): Promise<NextSessionCardData | null> {
  const from = now.toISOString().replace(/\.\d{3}Z$/, "Z");
  const slots = await listSlots(token, { from }).catch(orNull);
  const [next] = (slots ?? [])
    .filter((slot) => slot.status === "booked" && Date.parse(slot.start_time) > now.getTime())
    .sort((a, b) => Date.parse(a.start_time) - Date.parse(b.start_time));
  const patient = patients.find((one) => one.patient_id === next?.patient_id);
  if (!next || !patient || !isPatientId(patient.patient_id)) return null;
  const brief = await getBrief(token, patient.patient_id).catch(orNull);
  const start = new Date(next.start_time);
  return {
    patientId: patient.patient_id,
    name: patient.display_name,
    day: formatDayAndMonth(start, timeZone),
    time: formatClock(start, timeZone),
    hasBrief: brief !== null,
  };
}
