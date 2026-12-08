"use server";

// Opening, hiding, publishing and cancelling hours. Form data is checked before a service is called.
import { publishSlot, setSlotPublished, withdrawSlot } from "../../../lib/api/appointments";
import { ApiError } from "../../../lib/api/client";
import { getConfig } from "../../../lib/config";
import { weekDates } from "../../../lib/grid";
import { withSession } from "../../../lib/session";
import { AVAILABILITY_MESSAGES, availabilityErrorMessage, isSlotId } from "../../../lib/therapist-text";
import { zonedToIso } from "../../../lib/time";
import { GRID_HOURS, parseWeekOffset, weekStart } from "../../../lib/week";

export type SlotResult = { ok: true } | { ok: false; message: string };

const refused = (message: string): SlotResult => ({ ok: false, message });
const isFuture = (iso: string) => Date.parse(iso) > Date.now();

/** A 401 sends the user to /login; every other failure is a fixed Hebrew message. */
function asTherapist(work: (token: string) => Promise<unknown>): Promise<SlotResult> {
  return withSession("therapist", async (session): Promise<SlotResult> => {
    try {
      await work(session.token);
      return { ok: true };
    } catch (error) {
      if (error instanceof ApiError && error.kind !== "unauthorized") return refused(availabilityErrorMessage(error.kind));
      throw error;
    }
  });
}

/** The start of a grid hour of the visible week that has not started, or null. */
function openableStart(input: { week: number; date: string; hour: number } | undefined): string | null {
  const { week, date, hour } = input ?? {};
  // The same limits as the page's ?week=.
  if (typeof week !== "number" || parseWeekOffset(String(week)) !== week) return null;
  if (typeof date !== "string" || typeof hour !== "number" || !GRID_HOURS.includes(hour)) return null;
  const { APP_TIME_ZONE: timeZone } = getConfig();
  if (!weekDates(weekStart(new Date(), timeZone, week)).includes(date)) return null;
  const start = zonedToIso(date, `${String(hour).padStart(2, "0")}:00`, timeZone);
  return start !== null && isFuture(start) ? start : null;
}

/** Creates the slot already published, in one write: it is never left half open. */
export async function openSlotAction(input: { week: number; date: string; hour: number }): Promise<SlotResult> {
  const start = openableStart(input);
  if (start === null) return refused(AVAILABILITY_MESSAGES.refused);
  return asTherapist((token) => publishSlot(token, start, true));
}

export async function setSlotPublishedAction(slotId: string, published: boolean): Promise<SlotResult> {
  if (!isSlotId(slotId)) return refused(AVAILABILITY_MESSAGES.slotMissing);
  if (typeof published !== "boolean" || !isFuture(slotId)) return refused(AVAILABILITY_MESSAGES.refused);
  return asTherapist((token) => setSlotPublished(token, slotId, published));
}

/**
 * Cancels a free slot. The service's cancel also cancels a booked one, so the slot is hidden first:
 * that fails with 409 if a patient booked it meanwhile, and a hidden slot cannot be booked.
 */
export async function cancelSlotAction(slotId: string): Promise<SlotResult> {
  if (!isSlotId(slotId)) return refused(AVAILABILITY_MESSAGES.slotMissing);
  if (!isFuture(slotId)) return refused(AVAILABILITY_MESSAGES.refused);
  return asTherapist(async (token) => {
    await setSlotPublished(token, slotId, false);
    await withdrawSlot(token, slotId);
  });
}
