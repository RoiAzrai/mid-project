"use server";

// One message to the assistant. The browser gets the reply or a fixed Hebrew message: never a
// token, a service URL or a response body.
import { cancelAssistantAction, confirmAssistantAction, sendToAssistant } from "../../../lib/api/ai";
import { ApiError } from "../../../lib/api/client";
import {
  assistantErrorMessage,
  isProposalId,
  isSessionId,
  confirmErrorMessage,
  PROPOSAL_MESSAGES,
  proposalErrorMessage,
  recentMessages,
  type AssistantAnswer,
  type ChatMessage,
} from "../../../lib/assistant";
import { briefView, handbookSourceText } from "../../../lib/brief";
import { getConfig } from "../../../lib/config";
import { withSession } from "../../../lib/session";

type Result = { ok: true; answer: AssistantAnswer } | { ok: false; message: string };

/** `sessionId` is the browser's id for this conversation; without a valid one the assistant makes no proposal. */
export async function sendMessageAction(messages: ChatMessage[], sessionId?: string): Promise<Result> {
  return withSession("therapist", async (session): Promise<Result> => {
    const { ASSISTANT_MAX_MESSAGES, APP_TIME_ZONE } = getConfig();
    try {
      // Trimmed here too: what a browser sends is not trusted.
      const result = await sendToAssistant(session.token, recentMessages(messages, ASSISTANT_MAX_MESSAGES), isSessionId(sessionId) ? sessionId : undefined);
      return {
        ok: true,
        answer: {
          reply: result.reply,
          patientId: result.patient_id,
          brief: result.brief && briefView(result.brief, APP_TIME_ZONE),
          handbookSources: result.handbook_sources.map(handbookSourceText),
          patients: result.patients.map((p) => ({ patientId: p.patient_id, name: p.display_name })),
          proposal: result.proposal && {
            proposalId: result.proposal.proposal_id,
            cardText: result.proposal.card_text,
            action: result.proposal.action,
          },
          missingSummaries: result.missing_summaries.map((m) => ({ name: m.patient_name, when: m.when })),
        },
      };
    } catch (error) {
      // A 401 sends the user to /login.
      if (error instanceof ApiError && error.kind !== "unauthorized") return { ok: false, message: assistantErrorMessage(error.kind) };
      throw error;
    }
  });
}

export type ProposalResult = { ok: true; message: string } | { ok: false; message: string };

/** The Confirm button: the one way a proposal is saved. The ids are the page's own; the service checks them again. */
export async function confirmActionAction(proposalId: string, sessionId: string): Promise<ProposalResult> {
  return runProposal(proposalId, sessionId, confirmAssistantAction, PROPOSAL_MESSAGES.saved, (error) =>
    confirmErrorMessage(error.kind, error.outcome),
  );
}

/** The Cancel button. */
export async function cancelActionAction(proposalId: string, sessionId: string): Promise<ProposalResult> {
  return runProposal(proposalId, sessionId, cancelAssistantAction, PROPOSAL_MESSAGES.cancelled, (error) =>
    proposalErrorMessage(error.kind),
  );
}

function runProposal(
  proposalId: string,
  sessionId: string,
  call: typeof confirmAssistantAction,
  done: string,
  failure: (error: ApiError) => string,
): Promise<ProposalResult> {
  return withSession("therapist", async (session): Promise<ProposalResult> => {
    if (!isProposalId(proposalId) || !isSessionId(sessionId)) return { ok: false, message: PROPOSAL_MESSAGES.invalid };
    try {
      await call(session.token, proposalId, sessionId);
      return { ok: true, message: done };
    } catch (error) {
      // A 401 sends the user to /login; every other failure is a fixed Hebrew message, never the service's.
      if (error instanceof ApiError && error.kind !== "unauthorized") return { ok: false, message: failure(error) };
      throw error;
    }
  });
}
