"use server";

// A shared summary's PDF, for the patient. Only from the patient's own published list: anything else is not
// found. The patient's token and id come from the session. Clinical text: never logged, never in a URL or an error.
import { ApiError } from "../../../lib/api/client";
import { listPublishedNotes } from "../../../lib/api/records";
import { getConfig } from "../../../lib/config";
import { isListed } from "../../../lib/notes";
import { withSession } from "../../../lib/session";
import { summaryFileNames } from "../../../lib/summary-file";
import { patientSummaryPrint, type SummaryDownload } from "../../../lib/summary-print";
import { isNoteId } from "../../../lib/therapist-text";

const NOT_FOUND = "הסיכום לא נמצא.";
const LOAD_FAILED = "לא הצלחנו לטעון את הסיכומים. נסו שוב בעוד רגע.";

const refuse = (message: string): SummaryDownload => ({ ok: false, message });

export async function downloadPatientSummaryAction(noteId: string): Promise<SummaryDownload> {
  if (!isNoteId(noteId)) return refuse(NOT_FOUND);
  const timeZone = getConfig().APP_TIME_ZONE;
  return withSession("patient", async (session): Promise<SummaryDownload> => {
    let notes;
    try {
      notes = await listPublishedNotes(session.token, session.patientId);
    } catch (error) {
      if (error instanceof ApiError && error.kind !== "unauthorized") return refuse(LOAD_FAILED);
      throw error; // a 401 goes to /login
    }
    const listed = notes.filter((note) => isListed(note, session.patientId));
    const note = listed.find((item) => item.note_id === noteId);
    if (!note) return refuse(NOT_FOUND);
    const names = summaryFileNames(listed.map((item) => ({ id: item.note_id, created_at: item.created_at })), timeZone);
    return {
      ok: true,
      doc: patientSummaryPrint(note, { therapistName: session.therapistName ?? null, timeZone }),
      fileName: names.get(noteId) ?? "therabrief-summary.pdf",
    };
  });
}
