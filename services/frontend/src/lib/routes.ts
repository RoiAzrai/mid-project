import type { Role } from "./tokens";

/** The header of GET /session: the therapist the conversation belongs to, URI encoded. Never in the URL, never
 * logged. */
export const SESSION_OWNER_HEADER = "x-conversation-owner";

/** Where each role lands after login, and where the proxy sends a user who opened the other role's screen. */
export const HOME: Record<Role, string> = {
  therapist: "/therapist",
  patient: "/patient",
};
