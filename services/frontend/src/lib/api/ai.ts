// ai-service endpoints used by the screens. Server-side only, with the therapist's own token.
import type { ChatMessage } from "../assistant";
import { callService } from "./client";
import { ActionDone, AssistantReply, Brief } from "./schemas";

/** Writes a new brief and saves it. It can take long, and it is never retried here. */
export const createBrief = (token: string, patientId: string) =>
  callService("ai", `/patients/${encodeURIComponent(patientId)}/brief`, { token, method: "POST", schema: Brief });

/** The recent messages, the user's last, and the id of this conversation. It may write and save a brief, so it is never retried here. */
export const sendToAssistant = (token: string, messages: ChatMessage[], sessionId?: string) =>
  callService("ai", "/assistant/messages", {
    token,
    method: "POST",
    body: sessionId ? { messages, session_id: sessionId } : { messages },
    schema: AssistantReply,
  });

/** Runs a proposal the assistant made: the therapist's button. It saves, so it is never retried here. */
export const confirmAssistantAction = (token: string, proposalId: string, sessionId: string) =>
  callService("ai", `/assistant/actions/${encodeURIComponent(proposalId)}/confirm`, {
    token,
    method: "POST",
    body: { session_id: sessionId },
    schema: ActionDone,
  });

/** The Cancel button: the proposal is never run. */
export const cancelAssistantAction = (token: string, proposalId: string, sessionId: string) =>
  callService("ai", `/assistant/actions/${encodeURIComponent(proposalId)}/cancel`, {
    token,
    method: "POST",
    body: { session_id: sessionId },
    schema: ActionDone,
  });
