// appointments-service endpoints used by the M4 screens (build-plan "M4.1 contracts").
import { z } from "zod";

import { callService } from "./client";
import { Appointment, PatientSlot, Slot } from "./schemas";

const slot = (slotId: string) => `/slots/${encodeURIComponent(slotId)}`;

function slotsPath(range: { from?: string; to?: string }): string {
  const query = new URLSearchParams();
  if (range.from) query.set("from", range.from);
  if (range.to) query.set("to", range.to);
  const text = query.toString();
  return text ? `/slots?${text}` : "/slots";
}

/** The therapist's view: all own slots in the range. */
export const listSlots = (token: string, range: { from?: string; to?: string } = {}) =>
  callService("appointments", slotsPath(range), { token, schema: z.array(Slot) });

/** The patient's view: the therapist's published, free, future slots. */
export const listOpenSlots = (token: string, range: { from?: string; to?: string } = {}) =>
  callService("appointments", slotsPath(range), { token, schema: z.array(PatientSlot) });

/** startTime: ISO 8601 with an offset (lib/time.ts zonedToIso). */
export const publishSlot = (token: string, startTime: string, published = true) =>
  callService("appointments", "/slots", {
    token,
    method: "POST",
    body: { start_time: startTime, published },
    schema: Slot,
  });

export const setSlotPublished = (token: string, slotId: string, published: boolean) =>
  callService("appointments", `${slot(slotId)}/publish`, { token, method: "PUT", body: { published }, schema: Slot });

export const withdrawSlot = (token: string, slotId: string) =>
  callService("appointments", `${slot(slotId)}/cancel`, { token, method: "POST", schema: Slot });

export const bookSlot = (token: string, slotId: string) =>
  callService("appointments", `${slot(slotId)}/booking`, { token, method: "POST", schema: Appointment });

export const cancelBooking = (token: string, slotId: string) =>
  callService("appointments", `${slot(slotId)}/booking`, { token, method: "DELETE", schema: PatientSlot });

export const listAppointments = (token: string, patientId: string) =>
  callService("appointments", `/patients/${encodeURIComponent(patientId)}/appointments`, {
    token,
    schema: z.array(Appointment),
  });
