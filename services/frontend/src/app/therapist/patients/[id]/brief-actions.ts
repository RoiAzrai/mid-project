"use server";

// Creating the pre-session brief. The browser gets the brief or a fixed Hebrew message: never a
// token, a service URL or a response body.
import { createBrief } from "../../../../lib/api/ai";
import { ApiError } from "../../../../lib/api/client";
import { BRIEF_MESSAGES, briefErrorMessage, briefView, type BriefView } from "../../../../lib/brief";
import { getConfig } from "../../../../lib/config";
import { withSession } from "../../../../lib/session";
import { isPatientId } from "../../../../lib/therapist-text";

type Result = { ok: true; brief: BriefView } | { ok: false; message: string };

export async function createBriefAction(patientId: string): Promise<Result> {
  return withSession("therapist", async (session): Promise<Result> => {
    if (!isPatientId(patientId)) return { ok: false, message: BRIEF_MESSAGES.patientMissing };
    try {
      return { ok: true, brief: briefView(await createBrief(session.token, patientId), getConfig().APP_TIME_ZONE) };
    } catch (error) {
      // A 401 sends the user to /login.
      if (error instanceof ApiError && error.kind !== "unauthorized") return { ok: false, message: briefErrorMessage(error.kind) };
      throw error;
    }
  });
}
