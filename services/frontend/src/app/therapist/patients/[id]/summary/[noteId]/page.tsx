// One approved summary as a printable page. The browser's print dialog saves it as a PDF.
// Only the therapist who owns the patient can open it: records-service answers 403 for anyone else.
import type { Metadata } from "next";
import { cache } from "react";

import { Alert } from "../../../../../../components/Alert";
import { SummaryPrintView } from "../../../../../../components/summary/SummaryPrintView";
import { ApiError } from "../../../../../../lib/api/client";
import { getNote, getPatient } from "../../../../../../lib/api/records";
import { getConfig } from "../../../../../../lib/config";
import { summaryPrint, type SummaryDocumentData } from "../../../../../../lib/summary-print";
import { isNoteId, THERAPIST_MESSAGES } from "../../../../../../lib/therapist-text";
import { loadPatient } from "../../load-patient";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ id: string; noteId: string }> };

/** One read per request: the title and the page both use it. */
const loadSummary = cache((id: string, noteId: string) => {
  const { APP_TIME_ZONE: timeZone } = getConfig();
  return loadPatient(id, async (token, therapistName): Promise<SummaryDocumentData | { error: string }> => {
    if (!isNoteId(noteId)) return { error: THERAPIST_MESSAGES.noteMissing };
    const [patient, note] = await Promise.all([
      getPatient(token, id),
      getNote(token, id, noteId).catch((error) => {
        if (error instanceof ApiError && error.kind === "not-found") return null;
        throw error;
      }),
    ]);
    // Only an approved written note or recording is a summary. A draft, a PDF or another patient's note is not found.
    if (!note || note.patient_id !== id || note.type === "pdf" || note.status !== "approved") {
      return { error: THERAPIST_MESSAGES.noteMissing };
    }
    return summaryPrint(note, { patientName: patient.display_name, therapistName, timeZone });
  });
});

/** The browser suggests this as the PDF's file name. It holds the day only, never the patient's name. */
export async function generateMetadata({ params }: Params): Promise<Metadata> {
  const { id, noteId } = await params;
  const loaded = await loadSummary(id, noteId);
  return "error" in loaded ? {} : { title: loaded.title };
}

export default async function Page({ params }: Params) {
  const { id, noteId } = await params;
  const loaded = await loadSummary(id, noteId);

  if ("error" in loaded) return <Alert tone="danger">{loaded.error}</Alert>;

  return <SummaryPrintView backHref={`/therapist/patients/${id}`} backLabel="חזרה לדף המטופל/ת" doc={loaded} />;
}
