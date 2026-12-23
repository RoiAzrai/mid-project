"use server";

// What the pre-session reminder card asks about once a minute. No model call, and the patient's
// name is never read here, so it cannot reach the browser. It never redirects: nobody asked for
// it, and leaving the page would lose what is being typed.
import { cookies } from "next/headers";

import { listSlots } from "../../lib/api/appointments";
import { ApiError } from "../../lib/api/client";
import { getBrief } from "../../lib/api/records";
import { getConfig } from "../../lib/config";
import type { NextSession } from "../../lib/reminder";
import { isPatientId } from "../../lib/therapist-text";
import { formatClock, formatDayAndMonth, formatLongDate } from "../../lib/time";
import { SESSION_COOKIE, settingsFrom, verifyToken } from "../../lib/tokens";

/** `changed`: another therapist is logged in than the one who asks. */
type Result = { ok: true; session: NextSession | null } | { ok: false; changed?: undefined } | { ok: false; changed: true; owner: string };

const utcText = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");

/** No card: there is no upcoming appointment, or the session is over. */
const NONE: Result = { ok: true, session: null };

/** The earliest booked appointment that starts within the reminder time. A started one is skipped. `owner` is
 * the therapist this tab works for: for another one nothing is read. */
export async function nextSessionAction(owner?: string): Promise<Result> {
  const config = getConfig();
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  const visitor = verifyToken(token, settingsFrom(config));
  if (!token || visitor?.role !== "therapist") return NONE;
  if (owner !== undefined && owner !== visitor.therapistId) return { ok: false, changed: true, owner: visitor.therapistId };
  const { APP_TIME_ZONE: timeZone, REMINDER_MINUTES: windowMinutes } = config;
  const now = Date.now();
  try {
    const slots = await listSlots(token, { from: utcText(now), to: utcText(now + windowMinutes * 60_000) });
    const [next] = slots
      .filter((slot) => slot.status === "booked" && Date.parse(slot.start_time) > now)
      .sort((a, b) => Date.parse(a.start_time) - Date.parse(b.start_time));
    const patientId = next?.patient_id;
    if (!patientId || !isPatientId(patientId)) return NONE;
    const brief = await getBrief(token, patientId).catch((error) => {
      if (error instanceof ApiError && error.kind === "not-found") return null;
      throw error;
    });
    const day = (date: Date) => formatLongDate(date, timeZone);
    return {
      ok: true,
      session: {
        slotId: next.slot_id,
        patientId,
        startsAt: Date.parse(next.start_time),
        date: formatDayAndMonth(new Date(next.start_time), timeZone),
        time: formatClock(new Date(next.start_time), timeZone),
        briefToday: brief !== null && day(new Date(brief.generated_at)) === day(new Date(now)),
        windowMinutes,
      },
    };
  } catch (error) {
    if (!(error instanceof ApiError)) throw error;
    // A 401 hides the card. Anything else: it asks again in a minute.
    return error.kind === "unauthorized" ? NONE : { ok: false };
  }
}
