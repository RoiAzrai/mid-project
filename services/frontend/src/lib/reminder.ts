// The pre-session reminder: when its card shows, and what the browser remembers about it. What is remembered is
// ids and times only: never a patient name or clinical text. Browser only.

export const SNOOZE_MINUTES = 5;
/** While a session is in progress the next one is marked only this long before it, and only by the bubble's dot. */
export const QUIET_MINUTES = 10;
const MINUTE_MS = 60_000;

/**
 * The next booked appointment, as the server gives it to the card. `date` is "יום שלישי, 8 בדצמבר",
 * `time` is "14:45", and `windowMinutes` is how long before it the card shows (REMINDER_MINUTES).
 */
export type NextSession = {
  slotId: string;
  patientId: string;
  /** The full name, or null when it could not be read. In memory only. */
  name: string | null;
  startsAt: number;
  date: string;
  time: string;
  briefToday: boolean;
  windowMinutes: number;
  /** When the session in progress ends: until then only the dot shows. null when there is none. */
  quietUntil: number | null;
};
/** Closed, or snoozed until a moment. */
export type Choice = { closed: true } | { until: number };

export const appointmentKey = (session: NextSession) => `${session.slotId}:${session.patientId}`;

/** The card from `windowMinutes` before the appointment until it starts, or null when there is none now. */
export function reminderPhase(session: NextSession, choice: Choice | null, now: number) {
  const left = session.startsAt - now;
  if (left <= 0 || left > session.windowMinutes * MINUTE_MS) return null;
  if (choice && ("closed" in choice || now < choice.until)) return null;
  return { minutes: Math.ceil(left / MINUTE_MS), canSnooze: left >= SNOOZE_MINUTES * MINUTE_MS };
}

export const snoozeFrom = (now: number): Choice => ({ until: now + SNOOZE_MINUTES * MINUTE_MS });

/** One unit in Hebrew: one and two have their own words. */
const unit = (count: number, one: string, two: string, many: string) =>
  count === 1 ? one : count === 2 ? two : `${count} ${many}`;

/** The time left, as days and hours, or under a day as hours and minutes: "יומיים ו-3 שעות". Up to an hour, minutes. */
export function timeLeftText(minutes: number): string {
  if (minutes > 1 && minutes <= 60) return `${minutes} דקות`;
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
/** Flat, as it always was: a "snoozed" with no `until` is from an older version, and is over. */
type Saved = Record<string, { choice: "snoozed" | "closed"; until?: number; startsAt: number }>;

function savedChoices(): Saved {
  try {
    return JSON.parse(localStorage.getItem(CHOICES) ?? "{}") as Saved;
  } catch {
    return {};
  }
}

export function readChoice(session: NextSession): Choice | null {
  const saved = savedChoices()[appointmentKey(session)];
  if (saved?.choice === "closed") return { closed: true };
  return saved?.until ? { until: saved.until } : null;
}

/** Kept across reloads and tabs. Appointments that already started are dropped. */
export function saveChoice(session: NextSession, choice: Choice): void {
  const kept = Object.entries(savedChoices()).filter(([, saved]) => saved.startsAt > Date.now());
  const mine = "closed" in choice ? { choice: "closed" } : { choice: "snoozed", until: choice.until };
  const next = { ...Object.fromEntries(kept), [appointmentKey(session)]: { ...mine, startsAt: session.startsAt } };
  try {
    localStorage.setItem(CHOICES, JSON.stringify(next));
  } catch {
    // The card then remembers the choice only until the page is loaded again.
  }
}

// What the home page's next-session card asks of the patient page it opens. Not in the URL, and read once, so a
// reload never creates the brief again.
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
