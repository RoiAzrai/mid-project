"use server";

// What the pre-session reminder card asks about once a minute. No model call. The patient's full name is read for
// the card and never logged. It never redirects: nobody asked for it, and leaving the page would lose what is
// being typed.
import { cookies } from "next/headers";

import { listSlots } from "../../lib/api/appointments";
import { ApiError } from "../../lib/api/client";
import { getBrief, getPatient } from "../../lib/api/records";
import { KeysUnavailableError } from "../../lib/cognito-token";
import { getConfig } from "../../lib/config";
import { readSession, sessionCookie } from "../../lib/read-session";
import { QUIET_MINUTES, type NextSession } from "../../lib/reminder";
import { isPatientId } from "../../lib/therapist-text";
import { formatClock, formatDayAndMonth, formatLongDate } from "../../lib/time";
import type { Session } from "../../lib/tokens";

/** `changed`: another therapist is logged in than the one who asks. */
type Result = { ok: true; session: NextSession | null } | { ok: false; changed?: undefined } | { ok: false; changed: true; owner: string };

const utcText = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");

/** No card: there is no upcoming appointment, or the session is over. */
const NONE: Result = { ok: true, session: null };

/** How far back a session that is still going on may have started. Longer than any session. */
const RUNNING_LOOKBACK_MS = 12 * 60 * 60_000;

/** The earliest booked appointment that starts within the reminder time; while a session is in progress, only
 * within QUIET_MINUTES and marked with its end.
 * `owner` is the therapist this tab works for: for another one nothing is read. */
export async function nextSessionAction(owner?: string): Promise<Result> {
  const config = getConfig();
  const token = (await cookies()).get(sessionCookie(config))?.value;
  let visitor: Session | null;
  try {
    visitor = await readSession(token, config);
  } catch (error) {
    if (!(error instanceof KeysUnavailableError)) throw error;
    return { ok: false };
  }
  if (!token || visitor?.role !== "therapist") return NONE;
  if (owner !== undefined && owner !== visitor.therapistId) return { ok: false, changed: true, owner: visitor.therapistId };
  const { APP_TIME_ZONE: timeZone, REMINDER_MINUTES: windowMinutes } = config;
  const now = Date.now();
  try {
    const slots = await listSlots(token, { from: utcText(now - RUNNING_LOOKBACK_MS), to: utcText(now + windowMinutes * 60_000) });
    const booked = slots.filter((slot) => slot.status === "booked");
    const running = booked.filter((slot) => Date.parse(slot.start_time) <= now && now < Date.parse(slot.end_time));
    const quietUntil = running.length ? Math.max(...running.map((slot) => Date.parse(slot.end_time))) : null;
    const [next] = booked
      .filter((slot) => Date.parse(slot.start_time) > now)
      .sort((a, b) => Date.parse(a.start_time) - Date.parse(b.start_time));
    const patientId = next?.patient_id;
    if (!patientId || !isPatientId(patientId)) return NONE;
    if (quietUntil !== null && Date.parse(next.start_time) - now > QUIET_MINUTES * 60_000) return NONE;
    const [brief, name] = await Promise.all([
      getBrief(token, patientId).catch((error) => {
        if (error instanceof ApiError && error.kind === "not-found") return null;
        throw error;
      }),
      // Without the name the reminder still says when.
      getPatient(token, patientId).then(
        (patient) => patient.display_name,
        (error) => {
          if (error instanceof ApiError && error.kind !== "unauthorized") return null;
          throw error;
        },
      ),
    ]);
    const day = (date: Date) => formatLongDate(date, timeZone);
    return {
      ok: true,
      session: {
        slotId: next.slot_id,
        patientId,
        name,
        startsAt: Date.parse(next.start_time),
        date: formatDayAndMonth(new Date(next.start_time), timeZone),
        time: formatClock(new Date(next.start_time), timeZone),
        briefToday: brief !== null && day(new Date(brief.generated_at)) === day(new Date(now)),
        windowMinutes,
        quietUntil,
      },
    };
  } catch (error) {
    if (!(error instanceof ApiError)) throw error;
    // A 401 hides the card. Anything else: it asks again in a minute.
    return error.kind === "unauthorized" ? NONE : { ok: false };
  }
}
