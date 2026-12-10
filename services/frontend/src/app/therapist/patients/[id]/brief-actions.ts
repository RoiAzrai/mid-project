"use server";

// Creating and deleting the pre-session brief. The browser gets the brief or a fixed Hebrew message: never a
// token, a service URL or a response body.
import { createBrief } from "../../../../lib/api/ai";
import { ApiError } from "../../../../lib/api/client";
import { deleteBrief } from "../../../../lib/api/records";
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

export async function deleteBriefAction(patientId: string): Promise<{ ok: true } | { ok: false; message: string }> {
  return withSession("therapist", async (session) => {
    if (!isPatientId(patientId)) return { ok: false as const, message: BRIEF_MESSAGES.patientMissing };
    try {
      await deleteBrief(session.token, patientId);
      return { ok: true as const };
    } catch (error) {
      if (!(error instanceof ApiError) || error.kind === "unauthorized") throw error;
      // None saved: what the therapist asked for is already so.
      if (error.kind === "not-found") return { ok: true as const };
      const message = error.kind === "forbidden" ? BRIEF_MESSAGES.patientMissing : BRIEF_MESSAGES.deleteFailed;
      return { ok: false as const, message };
    }
  });
}
