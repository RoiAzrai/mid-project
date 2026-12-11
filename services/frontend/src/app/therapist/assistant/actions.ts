"use server";

// One message to the assistant. The browser gets the reply or a fixed Hebrew message: never a
// token, a service URL or a response body.
import { sendToAssistant } from "../../../lib/api/ai";
import { ApiError } from "../../../lib/api/client";
import { assistantErrorMessage, recentMessages, type AssistantAnswer, type ChatMessage } from "../../../lib/assistant";
import { briefView, handbookSourceText } from "../../../lib/brief";
import { getConfig } from "../../../lib/config";
import { withSession } from "../../../lib/session";

type Result = { ok: true; answer: AssistantAnswer } | { ok: false; message: string };

export async function sendMessageAction(messages: ChatMessage[]): Promise<Result> {
  return withSession("therapist", async (session): Promise<Result> => {
    const { ASSISTANT_MAX_MESSAGES, APP_TIME_ZONE } = getConfig();
    try {
      // Trimmed here too: what a browser sends is not trusted.
      const result = await sendToAssistant(session.token, recentMessages(messages, ASSISTANT_MAX_MESSAGES));
      return {
        ok: true,
        answer: {
          reply: result.reply,
          patientId: result.patient_id,
          brief: result.brief && briefView(result.brief, APP_TIME_ZONE),
          handbookSources: result.handbook_sources.map(handbookSourceText),
          patients: result.patients.map((p) => ({ patientId: p.patient_id, name: p.display_name })),
        },
      };
    } catch (error) {
      // A 401 sends the user to /login.
      if (error instanceof ApiError && error.kind !== "unauthorized") return { ok: false, message: assistantErrorMessage(error.kind) };
      throw error;
    }
  });
}
