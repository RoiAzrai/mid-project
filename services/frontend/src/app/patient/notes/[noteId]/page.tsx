// One shared summary as a printable page. The browser's print dialog saves it as a PDF.
// The patient gets it only from their own published list: anything else is not found. No note text in the URL.
import type { Metadata } from "next";
import { cache } from "react";

import { Alert } from "../../../../components/Alert";
import { SummaryPrintView } from "../../../../components/summary/SummaryPrintView";
import { ApiError } from "../../../../lib/api/client";
import { listPublishedNotes } from "../../../../lib/api/records";
import { getConfig } from "../../../../lib/config";
import { isListed } from "../../../../lib/notes";
import { withSession } from "../../../../lib/session";
import { patientSummaryPrint, type SummaryDocumentData } from "../../../../lib/summary-print";
import { isNoteId } from "../../../../lib/therapist-text";

export const dynamic = "force-dynamic";

const NOT_FOUND = "הסיכום לא נמצא.";
const LOAD_FAILED = "לא הצלחנו לטעון את הסיכומים. נסו שוב בעוד רגע.";

type Params = { params: Promise<{ noteId: string }> };

/** One read per request: the title and the page both use it. */
const loadSummary = cache((noteId: string) =>
  withSession("patient", async (session): Promise<SummaryDocumentData | { error: string }> => {
    if (!isNoteId(noteId)) return { error: NOT_FOUND };
    let notes;
    try {
      notes = await listPublishedNotes(session.token, session.patientId);
    } catch (error) {
      if (error instanceof ApiError && error.kind !== "unauthorized") return { error: LOAD_FAILED };
      throw error; // a 401 goes to /login
    }
    const note = notes.find((item) => item.note_id === noteId && item.type !== "pdf" && isListed(item, session.patientId));
    if (!note) return { error: NOT_FOUND };
    return patientSummaryPrint(note, {
      therapistName: session.therapistName ?? null,
      timeZone: getConfig().APP_TIME_ZONE,
    });
  }),
);

/** The browser suggests this as the PDF's file name. It holds the day only. */
export async function generateMetadata({ params }: Params): Promise<Metadata> {
  const { noteId } = await params;
  const loaded = await loadSummary(noteId);
  return "error" in loaded ? {} : { title: loaded.title };
}

export default async function Page({ params }: Params) {
  const { noteId } = await params;
  const loaded = await loadSummary(noteId);

  if ("error" in loaded) return <Alert tone="danger">{loaded.error}</Alert>;

  return <SummaryPrintView backHref="/patient/notes" backLabel="חזרה לסיכומים שלי" doc={loaded} />;
}
