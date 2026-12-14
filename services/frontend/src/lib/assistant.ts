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
  /** A save the assistant proposes. Nothing is saved until the therapist presses the button. */
  proposal: { proposalId: string; cardText: string; action: string } | null;
  /** Past meetings without a summary, from the service's own tool result: a button each. The model never writes them. */
  missingSummaries: { name: string; when: string }[];
};

/** The label of a "write a summary" button, and the one fixed message it sends: a normal chat message, nothing more. */
export const WRITE_SUMMARY_LABEL = "כתוב סיכום";
/** On the button while the chat waits for the reply to its message. */
export const WRITING_SUMMARY_LABEL = "יוצר סיכום…";
export const summaryRequestMessage = (name: string) => `צור סיכום ל${name}`;

/** The id of one conversation, made in the browser and sent with each message. Not a secret: a
 * proposal is confirmed only with the id it was made under. */
/** A random id for a conversation. crypto.randomUUID needs a secure context (https or localhost), so without it
 * the id is built from getRandomValues, and only as a last resort from Math.random: it is not a secret,
 * only an id that a proposal is tied to. Every result passes isSessionId. */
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
export const isProposalId = (value: unknown): value is string => typeof value === "string" && /^[0-9a-f-]{36}$/.test(value);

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
  tagline: "העוזר האישי של הקליניקה",
  intro: "אפשר לשאול על הפגישות של היום, לבקש תקציר לפני פגישה או לחפש בנוהלי המרפאה.",
  unsaved: "השיחה לא נשמרת: יציאה מהמסך מוחקת אותה.",
  thinking: "העוזר חושב",
  slow: "זה יכול להימשך עד שתי דקות.",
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

export const PROPOSAL_MESSAGES = {
  confirm: "שמירה",
  cancel: "ביטול",
  saved: "הסיכום נשמר בתיק של המטופל/ת.",
  cancelled: "ההצעה בוטלה ושום דבר לא נשמר.",
  invalid: "ההצעה לא תקינה. אפשר לבקש הצעה חדשה.",
  gone: "ההצעה כבר טופלה, הוחלפה או שפג תוקפה. אפשר לבקש הצעה חדשה.",
  failed: "השמירה נכשלה ולא נשמר דבר. אפשר לבקש הצעה חדשה.",
  /** Shown on the clicked button while its request is pending. */
  confirming: "שומר...",
  cancelling: "מבטל...",
  /** The request may have reached the service: the note may exist, so it never says "nothing was saved". */
  unknown: "לא התקבל אישור שהסיכום נשמר. בדקו ברשימת הסיכומים של המטופל/ת לפני שמבקשים הצעה חדשה.",
} as const;

/** A fixed Hebrew message for a Cancel that failed: a cancel saves nothing, so a failure never leaves a save in doubt. */
export function proposalErrorMessage(kind: ApiErrorKind): string {
  const { gone, failed } = PROPOSAL_MESSAGES;
  return messageFor(kind, { "not-found": gone, conflict: gone, "invalid-input": gone, failed, timeout: failed, unavailable: failed, "bad-response": failed });
}

/**
 * A fixed Hebrew message for a Confirm that failed. "Nothing was saved" is said only when that is certain:
 * a 4xx answer (the service refused), or a 502 of the confirm route marked "not_saved". A timeout, a lost
 * connection, a bad response or any 5xx without that mark may have come after the note was created.
 */
export function confirmErrorMessage(kind: ApiErrorKind, outcome?: "unknown" | "not_saved"): string {
  const { gone, failed, unknown } = PROPOSAL_MESSAGES;
  if (outcome === "not_saved") return failed;
  if (outcome === "unknown") return unknown;
  return messageFor(kind, { "not-found": gone, conflict: gone, "invalid-input": gone, failed: unknown, timeout: unknown, unavailable: unknown, "bad-response": unknown });
}
