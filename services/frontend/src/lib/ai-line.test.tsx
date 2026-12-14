// Named rule (owner decision 11-12-2026): no screen or export says "made by AI". The source line stays.
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { BriefText } from "../app/therapist/patients/[id]/BriefSection";
import { NoteItem } from "../app/patient/notes/NoteItem";
import { SummaryDocument } from "../components/summary/SummaryDocument";
import { AI_RECORDING_LINE, TOGEPY_MARK } from "./ai-text";
import type { Note, PatientNote } from "./api/schemas";
import { briefView } from "./brief";
import { patientSummaries } from "./notes";
import { patientSummaryPrint, summaryPrint } from "./summary-print";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {} }) }));

const TZ = "Asia/Jerusalem";
const NOTE_ID = "20261201T090000000000Z-0123456789abcdef";
const note = (over: Partial<Note> = {}): Note => ({
  note_id: NOTE_ID,
  patient_id: "patient-1",
  type: "written",
  status: "approved",
  text: "תוכן לדוגמה",
  homework: null,
  s3_key: null,
  published: true,
  created_at: "2026-12-01T09:00:00+00:00",
  updated_at: "2026-12-01T09:00:00+00:00",
  appointment_id: null,
  attempt: null,
  failed_stage: null,
  error_code: null,
  files_deleted_at: null,
  edited_at: null,
  from_brief: false,
  ...over,
});
const patientNote = (type: PatientNote["type"]): PatientNote => ({
  note_id: NOTE_ID,
  patient_id: "patient-1",
  type,
  text: "תוכן לדוגמה",
  homework: null,
  created_at: "2026-12-01T09:00:00+00:00",
});
const therapistPdf = (over: Partial<Note>) => summaryPrint(note(over), { patientName: "נועה דמו", therapistName: "דנה דמו", timeZone: TZ });

describe("the source line", () => {
  it("under a brief has the list of sources and no AI label", () => {
    const brief = briefView(
      {
        status: "ok",
        generated_at: "2026-12-08T07:30:00Z",
        prompt_version: "brief-v1",
        record_sentences: [{ text: "SENTENCE", sources: [{ note_id: NOTE_ID, note_date: "2026-12-01" }] }],
        suggestions: [],
      },
      TZ,
    );
    const html = renderToStaticMarkup(<BriefText brief={brief} noteIds={[NOTE_ID]} />);
    expect(html).toContain('aria-label="מקורות"');
    expect(html).not.toContain("בינה מלאכותית");
  });

  it.each([
    ["audio", true],
    ["written", false],
  ] as const)("is on a patient's %s summary: %s", (type, shown) => {
    const [summary] = patientSummaries([patientNote(type)], "patient-1", TZ);
    const html = renderToStaticMarkup(<NoteItem summary={summary} open onToggle={() => {}} />);
    expect(html.includes(AI_RECORDING_LINE)).toBe(shown);
    expect(html).not.toContain("בינה מלאכותית");
  });

  it("is in the downloaded PDF of a recording summary", () => {
    expect(therapistPdf({ type: "audio" }).aiLine).toBe(AI_RECORDING_LINE);
    expect(renderToStaticMarkup(<SummaryDocument doc={therapistPdf({ type: "audio" })} />)).toContain(AI_RECORDING_LINE);
    expect(patientSummaryPrint(patientNote("audio"), { therapistName: null, timeZone: TZ }).aiLine).toBe(AI_RECORDING_LINE);
    expect(AI_RECORDING_LINE + TOGEPY_MARK).not.toContain("בינה מלאכותית");
  });

  it("test_the_badge_of_a_note_saved_from_a_brief_reads_a_saved_brief", () => {
    expect(TOGEPY_MARK).toBe("תקציר שנשמר");
  });

  // Named: the patient must never meet Togepy, and a PDF may be handed to the patient.
  it("test_the_togepy_marker_is_not_in_the_patient_view_or_any_pdf", () => {
    const forbidden = [TOGEPY_MARK, "Togepy", "נוצר מתקציר", "מקור: תקציר לפני פגישה"];
    const fromBrief = { ...patientNote("written"), from_brief: true } as PatientNote;
    const [summary] = patientSummaries([fromBrief], "patient-1", TZ);
    const patientHtml = renderToStaticMarkup(<NoteItem summary={summary} open onToggle={() => {}} />);
    const therapist = therapistPdf({ from_brief: true });
    const patientDoc = patientSummaryPrint(fromBrief, { therapistName: "דנה דמו", timeZone: TZ });
    const pdfs = [therapist, patientDoc].map((doc) => renderToStaticMarkup(<SummaryDocument doc={doc} />));
    for (const word of forbidden) {
      expect(patientHtml).not.toContain(word);
      for (const html of pdfs) expect(html).not.toContain(word);
      expect(JSON.stringify([therapist, patientDoc])).not.toContain(word);
    }
  });

  it("is not on a summary the therapist wrote", () => {
    expect(therapistPdf({}).aiLine).toBeUndefined();
    expect(renderToStaticMarkup(<SummaryDocument doc={therapistPdf({})} />)).not.toContain("בינה מלאכותית");
  });
});
