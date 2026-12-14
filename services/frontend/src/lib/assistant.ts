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
};

/** The id of one conversation, made in the browser and sent with each message. Not a secret: a
 * proposal is confirmed only with the id it was made under. */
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
} as const;

/** A fixed Hebrew message for a Confirm or Cancel that failed. A 404 and a 409 both mean the proposal is no longer open. */
export function proposalErrorMessage(kind: ApiErrorKind): string {
  const { gone, failed } = PROPOSAL_MESSAGES;
  return messageFor(kind, { "not-found": gone, conflict: gone, "invalid-input": gone, failed, timeout: failed, unavailable: failed, "bad-response": failed });
}
