"use server";

// One message to the assistant. The browser gets the reply or a fixed Hebrew message: never a
// token, a service URL or a response body.
import { unstable_rethrow } from "next/navigation";

import { sendToAssistant } from "../../../lib/api/ai";
import { ApiError } from "../../../lib/api/client";
import { getBrief, getPatient } from "../../../lib/api/records";
import { ASSISTANT_MESSAGES, assistantErrorMessage, isSessionId, recentMessages, type AssistantAnswer, type ChatMessage } from "../../../lib/assistant";
import { BRIEF_MESSAGES, briefView, handbookSourceText, type BriefView } from "../../../lib/brief";
import { getConfig } from "../../../lib/config";
import { requireSession, withSession } from "../../../lib/session";
import { isPatientId, isSlotId } from "../../../lib/therapist-text";
import { createBriefAction } from "../patients/[id]/brief-actions";

/** Another therapist logged in on this browser since the conversation began: nothing is sent for them. */
type Changed = { ok: false; changed: true; owner: string };
/** The session is over. Said, not redirected: Next would move the tab to /login from whatever screen the
 * therapist is on by now, and what is typed there would be lost. The chat decides (conversation.ts). */
type Expired = { ok: false; expired: true };
type Result = { ok: true; answer: AssistantAnswer } | { ok: false; message: string } | Changed | Expired;

async function orExpired<T>(work: () => Promise<T>): Promise<T | Expired> {
  try {
    return await work();
  } catch (error) {
    try {
      unstable_rethrow(error); // throws only for Next's own, here the redirect to /login
    } catch {
      return { ok: false, expired: true };
    }
    throw error;
  }
}

/** `sessionId` is the browser's id for this conversation; one that is not valid is not sent. `owner` is the
 * therapist the conversation belongs to. */
export async function sendMessageAction(messages: ChatMessage[], sessionId?: string, owner?: string): Promise<Result> {
  return orExpired(() => withSession("therapist", async (session): Promise<Result> => {
    if (owner !== undefined && owner !== session.therapistId) return { ok: false, changed: true, owner: session.therapistId };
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
          // The ids become a link to the new-summary page: an item whose id has another format is dropped.
          missingSummaries: result.missing_summaries
            .filter((m) => isPatientId(m.patient_id) && isSlotId(m.slot_id))
            .map((m) => ({ name: m.patient_name, when: m.when, patientId: m.patient_id, slotId: m.slot_id })),
        },
      };
    } catch (error) {
      // A 401 is an expired session.
      if (error instanceof ApiError && error.kind !== "unauthorized") return { ok: false, message: assistantErrorMessage(error.kind) };
      throw error;
    }
  }));
}

/** The brief button of the chat: the patient page's own creation, with the chat's own failure text (that
 * page's text asks for a refresh, which would erase the conversation). It is never retried. `withName`: the
 * reminder card asks, and it has no name; it is read once the brief is written, and may be missing. */
export async function createChatBriefAction(patientId: string, owner: string, withName = false): Promise<{ ok: true; brief: BriefView; name?: string } | { ok: false; message: string } | Changed | Expired> {
  return orExpired(async () => {
    const session = await requireSession("therapist");
    if (owner !== session.therapistId) return { ok: false, changed: true, owner: session.therapistId };
    const result = await createBriefAction(patientId);
    if (result.ok && !withName) return result;
    if (result.ok) {
      try {
        return { ...result, name: (await getPatient(session.token, patientId)).display_name };
      } catch (error) {
        if (!(error instanceof ApiError)) throw error;
        return result; // the brief is saved: it is shown all the same
      }
    }
    return { ok: false, message: result.message === BRIEF_MESSAGES.patientMissing ? result.message : ASSISTANT_MESSAGES.failed };
  });
}

/** The brief that is saved already, for the reminder card: read, never written, so no model call. */
export async function savedChatBriefAction(patientId: string, owner: string): Promise<{ ok: true; brief: BriefView } | { ok: false; message: string } | Changed | Expired> {
  return orExpired(() =>
    withSession("therapist", async (session) => {
      if (owner !== session.therapistId) return { ok: false, changed: true, owner: session.therapistId };
      if (!isPatientId(patientId)) return { ok: false, message: BRIEF_MESSAGES.patientMissing };
      try {
        return { ok: true, brief: briefView(await getBrief(session.token, patientId), getConfig().APP_TIME_ZONE) };
      } catch (error) {
        if (error instanceof ApiError && error.kind !== "unauthorized") return { ok: false, message: BRIEF_MESSAGES.loadFailed };
        throw error;
      }
    }),
  );
}
