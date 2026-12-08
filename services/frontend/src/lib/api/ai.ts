// ai-service endpoints used by the screens. Server-side only, with the therapist's own token.
import type { ChatMessage } from "../assistant";
import { callService } from "./client";
import { AssistantReply, Brief } from "./schemas";

/** Writes a new brief and saves it. It can take long, and it is never retried here. */
export const createBrief = (token: string, patientId: string) =>
  callService("ai", `/patients/${encodeURIComponent(patientId)}/brief`, { token, method: "POST", schema: Brief });

/** The recent messages, the user's last. It may write and save a brief, so it is never retried here. */
export const sendToAssistant = (token: string, messages: ChatMessage[]) =>
  callService("ai", "/assistant/messages", { token, method: "POST", body: { messages }, schema: AssistantReply });
