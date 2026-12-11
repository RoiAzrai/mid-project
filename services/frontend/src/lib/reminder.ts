// The pre-session reminder: when its card shows, and what the browser remembers about it. Ids and
// times only: never a patient name or clinical text. Browser only.

export const REMINDER_MINUTES = 60;
export const SECOND_REMINDER_MINUTES = 10;
const MINUTE_MS = 60_000;

/** The next booked appointment, as the server gives it to the card. `time` is "14:45". */
export type NextSession = { slotId: string; patientId: string; startsAt: number; time: string; briefToday: boolean };
export type Choice = "snoozed" | "closed";

export const appointmentKey = (session: NextSession) => `${session.slotId}:${session.patientId}`;

/** "early" from 60 minutes before, "soon" from 10 minutes before, null when there is no card. */
export function reminderPhase(session: NextSession, choice: Choice | null, now: number) {
  const left = session.startsAt - now;
  if (left <= 0 || left > REMINDER_MINUTES * MINUTE_MS || choice === "closed") return null;
  const minutes = Math.ceil(left / MINUTE_MS);
  if (left <= SECOND_REMINDER_MINUTES * MINUTE_MS) return { name: "soon" as const, minutes };
  return choice === "snoozed" ? null : { name: "early" as const, minutes };
}

const CHOICES = "tb_reminder_choices";
type Saved = Record<string, { choice: Choice; startsAt: number }>;

function savedChoices(): Saved {
  try {
    return JSON.parse(localStorage.getItem(CHOICES) ?? "{}") as Saved;
  } catch {
    return {};
  }
}

export const readChoice = (session: NextSession): Choice | null => savedChoices()[appointmentKey(session)]?.choice ?? null;

/** Kept across reloads and tabs. Appointments that already started are dropped. */
export function saveChoice(session: NextSession, choice: Choice): void {
  const kept = Object.entries(savedChoices()).filter(([, saved]) => saved.startsAt > Date.now());
  const next = { ...Object.fromEntries(kept), [appointmentKey(session)]: { choice, startsAt: session.startsAt } };
  try {
    localStorage.setItem(CHOICES, JSON.stringify(next));
  } catch {
    // The card then remembers the choice only until the page is loaded again.
  }
}

// What the card asks of the patient page it opens in a new tab. Not in the URL, and read once, so
// a reload never creates the brief again. localStorage: a new tab does not get this tab's session storage.
const REQUEST = "tb_brief_request";
const REQUEST_MS = 2 * MINUTE_MS;
export type BriefRequest = "create" | "show";

export function putBriefRequest(patientId: string, action: BriefRequest): void {
  try {
    localStorage.setItem(REQUEST, JSON.stringify({ patientId, action, at: Date.now() }));
  } catch {
    // The patient page still opens, with its own buttons.
  }
}

/** The request for this patient, or null. Reads and clears in one step. */
export function takeBriefRequest(patientId: string): BriefRequest | null {
  try {
    const request = JSON.parse(localStorage.getItem(REQUEST) ?? "null");
    if (request?.patientId !== patientId) return null;
    localStorage.removeItem(REQUEST);
    return Date.now() - request.at <= REQUEST_MS ? request.action : null;
  } catch {
    return null;
  }
}
