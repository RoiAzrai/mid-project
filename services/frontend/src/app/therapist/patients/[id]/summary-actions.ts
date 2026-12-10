"use server";

// A summary's PDF, for the therapist who owns the patient. Only an approved summary. The same checks as
// the patient screens: records-service answers 403 for another therapist's patient. Clinical text: never
// logged, never in a URL or an error.
import { ApiError } from "../../../../lib/api/client";
import { getNote, getPatient, listNotes } from "../../../../lib/api/records";
import type { Note } from "../../../../lib/api/schemas";
import { getConfig } from "../../../../lib/config";
import { summaryFileNames } from "../../../../lib/summary-file";
import { summaryPrint, type SummaryDownload } from "../../../../lib/summary-print";
import { isNoteId, isPatientId, THERAPIST_MESSAGES } from "../../../../lib/therapist-text";
import { loadPatient } from "./load-patient";

const refuse = (message: string): SummaryDownload => ({ ok: false, message });

/** An approved written note, or an approved recording with its summary. */
const isApprovedSummary = (note: Note) => note.status === "approved" && (note.type === "written" || (note.type === "audio" && Boolean(note.text)));

export async function downloadTherapistSummaryAction(patientId: string, noteId: string): Promise<SummaryDownload> {
  if (!isPatientId(patientId) || !isNoteId(noteId)) return refuse(THERAPIST_MESSAGES.noteMissing);
  const timeZone = getConfig().APP_TIME_ZONE;
  const loaded = await loadPatient(patientId, async (token, therapistName): Promise<SummaryDownload> => {
    const [patient, note, notes] = await Promise.all([
      getPatient(token, patientId),
      getNote(token, patientId, noteId).catch((error) => {
        if (error instanceof ApiError && error.kind === "not-found") return null;
        throw error;
      }),
      listNotes(token, patientId),
    ]);
    if (!note || note.patient_id !== patientId || !isApprovedSummary(note)) return refuse(THERAPIST_MESSAGES.noteMissing);
    // The numbering counts this patient's approved summaries, the same as the list's "(n)" titles.
    const names = summaryFileNames(
      notes.filter(isApprovedSummary).map((item) => ({ id: item.note_id, created_at: item.created_at })),
      timeZone,
    );
    return {
      ok: true,
      doc: summaryPrint(note, { patientName: patient.display_name, therapistName, timeZone }),
      fileName: names.get(noteId) ?? "therabrief-summary.pdf",
    };
  });
  return "error" in loaded ? refuse(loaded.error) : loaded;
}
