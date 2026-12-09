"use server";

import { ApiError } from "../../lib/api/client";
import { bookSlot, cancelBooking } from "../../lib/api/appointments";
import { setConsent } from "../../lib/api/records";
import { bookingErrorMessage, cancelErrorMessage } from "../../lib/booking-text";
import { CONSENT_NOT_SAVED, consentErrorMessage } from "../../lib/recordings";
import { withSession } from "../../lib/session";
import { isSlotId } from "../../lib/therapist-text";

export type BookResult = { ok: true; slotId: string; startTime: string; endTime: string } | { ok: false; message: string };
export type CancelResult = { ok: true } | { ok: false; message: string };

// Slot ids are the UTC start time ("2026-12-10T07:00:00Z"): letters, digits and : - . _ only.
const SLOT_ID = /^[A-Za-z0-9:._-]{1,100}$/;

/** The patient id is never an argument: the service takes it from the token. A 401 sends the user to /login. */
export async function bookSlotAction(slotId: string): Promise<BookResult> {
  if (typeof slotId !== "string" || !SLOT_ID.test(slotId)) return { ok: false, message: bookingErrorMessage("not-found") };
  return withSession("patient", async (session) => {
    try {
      const appointment = await bookSlot(session.token, slotId);
      return { ok: true, slotId: appointment.slot_id, startTime: appointment.start_time, endTime: appointment.end_time } as const;
    } catch (error) {
      if (error instanceof ApiError && error.kind !== "unauthorized") return { ok: false, message: bookingErrorMessage(error.kind) } as const;
      throw error;
    }
  });
}

export async function cancelAppointmentAction(slotId: string): Promise<CancelResult> {
  if (typeof slotId !== "string" || !SLOT_ID.test(slotId)) return { ok: false, message: cancelErrorMessage("not-found") };
  return withSession("patient", async (session) => {
    try {
      await cancelBooking(session.token, slotId);
      return { ok: true } as const;
    } catch (error) {
      if (error instanceof ApiError && error.kind !== "unauthorized") return { ok: false, message: cancelErrorMessage(error.kind) } as const;
      throw error;
    }
  });
}

/** The patient's own side only: the id is the session's, and the service picks the side by the role. */
export async function setPatientConsentAction(slotId: string, consent: boolean): Promise<CancelResult> {
  if (!isSlotId(slotId) || typeof consent !== "boolean") return { ok: false, message: CONSENT_NOT_SAVED };
  return withSession("patient", async (session) => {
    try {
      await setConsent(session.token, session.patientId, slotId, consent);
      return { ok: true } as const;
    } catch (error) {
      if (error instanceof ApiError && error.kind !== "unauthorized") {
        return { ok: false, message: consentErrorMessage(error.kind) } as const;
      }
      throw error;
    }
  });
}
