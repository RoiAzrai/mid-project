// One loader for both patient screens, so they refuse and fail in the same way.
import { ApiError } from "../../../../lib/api/client";
import { withSession } from "../../../../lib/session";
import { isPatientId, THERAPIST_MESSAGES } from "../../../../lib/therapist-text";

export function loadPatient<T>(id: string, read: (token: string, therapistName: string, therapistId: string) => Promise<T>): Promise<T | { error: string }> {
  return withSession("therapist", async (session): Promise<T | { error: string }> => {
    if (!isPatientId(id)) return { error: THERAPIST_MESSAGES.patientMissing };
    try {
      return await read(session.token, session.displayName, session.therapistId);
    } catch (error) {
      if (!(error instanceof ApiError) || error.kind === "unauthorized") throw error; // a 401 goes to /login
      // Only a 403 says something about the patient. Nothing else here is about one note.
      return { error: error.kind === "forbidden" ? THERAPIST_MESSAGES.patientMissing : THERAPIST_MESSAGES.generic };
    }
  });
}
