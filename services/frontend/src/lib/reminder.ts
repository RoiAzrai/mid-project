// The pre-session reminder: when its card shows, and what the browser remembers about it. Ids and
// times only: never a patient name or clinical text. Browser only.

export const SECOND_REMINDER_MINUTES = 10;
const MINUTE_MS = 60_000;

/**
 * The next booked appointment, as the server gives it to the card. `date` is "יום שלישי, 8 בדצמבר",
 * `time` is "14:45", and `windowMinutes` is how long before it the card shows (REMINDER_MINUTES).
 */
export type NextSession = {
  slotId: string;
  patientId: string;
  startsAt: number;
  date: string;
  time: string;
  briefToday: boolean;
  windowMinutes: number;
};
export type Choice = "snoozed" | "closed";

export const appointmentKey = (session: NextSession) => `${session.slotId}:${session.patientId}`;

/** "early" from `windowMinutes` before, "soon" from 10 minutes before, null when there is no card. */
export function reminderPhase(session: NextSession, choice: Choice | null, now: number) {
  const left = session.startsAt - now;
  if (left <= 0 || left > session.windowMinutes * MINUTE_MS || choice === "closed") return null;
  const minutes = Math.ceil(left / MINUTE_MS);
  if (left <= SECOND_REMINDER_MINUTES * MINUTE_MS) return { name: "soon" as const, minutes };
  return choice === "snoozed" ? null : { name: "early" as const, minutes };
}

/** One unit in Hebrew: one and two have their own words. */
const unit = (count: number, one: string, two: string, many: string) =>
  count === 1 ? one : count === 2 ? two : `${count} ${many}`;

/** The time left, as days and hours, or under a day as hours and minutes: "יומיים ו-3 שעות". */
export function timeLeftText(minutes: number): string {
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor((minutes % 1440) / 60);
  const rest = minutes % 60;
  const parts = days
    ? [unit(days, "יום", "יומיים", "ימים"), hours && unit(hours, "שעה", "שעתיים", "שעות")]
    : [hours && unit(hours, "שעה", "שעתיים", "שעות"), rest && unit(rest, "דקה", "שתי דקות", "דקות")];
  const [first, second] = parts.filter(Boolean) as string[];
  if (!second) return first;
  // "ו-3 שעות" before digits, "ושעה" before a word.
  return `${first} ו${/^\d/.test(second) ? "-" : ""}${second}`;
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
