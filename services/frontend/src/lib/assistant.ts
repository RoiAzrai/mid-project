// The therapist assistant: what is sent, what the screen shows and its fixed messages. Used in the
// browser too: no server import. Messages and replies hold clinical text: never logged or stored.
import type { ApiErrorKind } from "./api/client";
import type { BriefView } from "./brief";
import { messageFor } from "./messages.he";

/** ai-service's limit on one message (schemas.py ChatMessage). */
export const MESSAGE_MAX_CHARS = 2000;

export type ChatMessage = { role: "user" | "assistant"; content: string };

/** What the screen shows of a reply. */
export type AssistantAnswer = {
  reply: string;
  /** Set together with the brief. */
  patientId: string | null;
  brief: BriefView | null;
  handbookSources: string[];
  /** The patients the reply is about, for the actions under it. */
  patients: { patientId: string; name: string }[];
  /** Past meetings without a summary, from the service's own tool result: a link each. The model never writes them.
   * The ids passed isPatientId and isSlotId. */
  missingSummaries: { name: string; when: string; patientId: string; slotId: string }[];
};

/** The label of a "write a summary" link: it opens the new-summary page of that meeting, where the therapist writes it. */
export const WRITE_SUMMARY_LABEL = "כתוב סיכום";

/** A random id for a conversation, sent with each message (ai-service accepts it and, since decision 49, does not use
 * it). crypto.randomUUID needs a secure context (https or localhost), so without it the id is built from
 * getRandomValues, and only as a last resort from Math.random: it is not a secret. Every result passes isSessionId. */
export function newSessionId(): string {
  const c = typeof crypto === "undefined" ? undefined : crypto;
  if (typeof c?.randomUUID === "function") return c.randomUUID();
  const bytes = new Uint8Array(16);
  if (typeof c?.getRandomValues === "function") c.getRandomValues(bytes);
  else for (let i = 0; i < 16; i++) bytes[i] = Math.floor(Math.random() * 256);
  bytes[6] = (bytes[6] & 0x0f) | 0x40; // version 4
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export const isSessionId = (value: unknown): value is string => typeof value === "string" && /^[0-9A-Za-z_-]{8,64}$/.test(value);

/** The last `max` messages, as the server takes them: role and content only, each within the limit. */
export function recentMessages(messages: ChatMessage[], max: number): ChatMessage[] {
  // By code points, as the server counts: a cut never splits a character in two.
  return messages
    .slice(-max)
    .map(({ role, content }) => ({ role, content: Array.from(content).slice(0, MESSAGE_MAX_CHARS).join("") }));
}

/** True when the turn at `at` is the first of a run by the same speaker: it gets the mark and more room above it. */
export function startsGroup(turns: { role: ChatMessage["role"] }[], at: number): boolean {
  return at === 0 || turns[at - 1].role !== turns[at].role;
}

export const ASSISTANT_MESSAGES = {
  intro: "אפשר לשאול על הפגישות של היום, לבקש תקציר לפני פגישה או לחפש בנוהלי המרפאה.",
  /** In the header row; the full sentence is in the empty chat. */
  unsavedShort: "השיחה לא נשמרת",
  unsaved: "השיחה לא נשמרת: רענון הדף או יציאה מהמערכת מוחקים אותה.",
  /** Read by a screen reader only, while the dots show. */
  thinking: "העוזר חושב",
  newChat: "שיחה חדשה",
  latest: "מעבר להודעה האחרונה",
  switched: "ההתחברות השתנתה, ולכן השיחה נוקתה. מה שנכתב כאן ועדיין לא נשלח נמחק.",
  tooLongWithName: "ההודעה ארוכה מדי יחד עם שם המטופל/ת. אפשר לקצר אותה או להסיר את השם.",
  failed:
    'לא התקבלה תשובה מהעוזר. נסו לשלוח שוב. אם ביקשתם תקציר, ייתכן שהוא כבר נשמר: בדף המטופל/ת לחצו על "הצג תקציר אחרון" ובדקו את התאריך.',
} as const;

/** A fixed Hebrew message for a failed send. */
export function assistantErrorMessage(kind: ApiErrorKind): string {
  const { failed } = ASSISTANT_MESSAGES;
  return messageFor(kind, {
    "not-found": failed,
    conflict: failed,
    failed,
    timeout: failed,
    unavailable: failed,
    "bad-response": failed,
  });
}

/** The line of a brief asked for with the button: it is also what the history holds of that turn. */
export const briefReply = (name?: string) => (name ? `התקציר לפני הפגישה עם ${name}:` : "התקציר לפני הפגישה הבאה:");
