// The patient's download of one shared summary: only from their own published list. Only fetch is fake.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { signToken } from "../../../lib/tokens";
import { jsonResponse, Redirect, TEST_ENV, TEST_TOKEN_SETTINGS } from "../../../test/env";

const token = signToken(
  { role: "patient", therapistId: "therapist-demo", patientId: "patient-1", displayName: "נועה דמו", therapistName: "ד״ר דנה דמו" },
  TEST_TOKEN_SETTINGS,
);
const tokenWithoutTherapist = signToken(
  { role: "patient", therapistId: "therapist-demo", patientId: "patient-1", displayName: "נועה דמו" },
  TEST_TOKEN_SETTINGS,
);
let activeToken = token;
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => ({ name: "tb_session", value: activeToken }) }) }));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw new Redirect(url);
  },
}));

const { downloadPatientSummaryAction } = await import("./summary-actions");

const NOTE_ID = "20261207T080000000000Z-0123456789abcdef";
const OTHER_ID = "20261207T120000000000Z-aaaaaaaaaaaaaaaa";
const NOT_FOUND = "הסיכום לא נמצא.";
const LOAD_FAILED = "לא הצלחנו לטעון את הסיכומים. נסו שוב בעוד רגע.";
const note = (over: object = {}) => ({
  note_id: NOTE_ID,
  patient_id: "patient-1",
  type: "audio",
  text: "SUMMARY-TEXT\nשורה שנייה",
  homework: "HOMEWORK-ONE",
  created_at: "2026-12-07T09:00:00+00:00",
  ...over,
});

let fetchMock: ReturnType<typeof vi.fn>;
let consoleSpies: ReturnType<typeof vi.spyOn>[];
const serve = (notes: unknown, status = 200) =>
  fetchMock.mockResolvedValue(status === 200 ? jsonResponse(notes) : jsonResponse({ detail: "internal patient-1" }, status));

beforeEach(() => {
  for (const [key, value] of Object.entries(TEST_ENV)) vi.stubEnv(key, value);
  activeToken = token;
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
  consoleSpies = (["log", "info", "warn", "error", "debug", "trace", "dir", "table"] as const).map((method) => vi.spyOn(console, method));
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("the patient's summary download", () => {
  it("returns an own published summary with the date, text, homework and the therapist's name, and no patient name", async () => {
    serve([note()]);
    const result = await downloadPatientSummaryAction(NOTE_ID);
    expect(result).toEqual({
      ok: true,
      fileName: "therabrief-summary-2026-12-07.pdf",
      doc: {
        title: "TheraBrief-summary-2026-12-07",
        badge: null,
        details: [
          { label: "מטפל/ת", value: "ד״ר דנה דמו" },
          { label: "תאריך הסיכום", value: "7 בדצמבר 2026" },
        ],
        paragraphs: ["SUMMARY-TEXT", "שורה שנייה"],
        tasks: ["HOMEWORK-ONE"],
        signature: "ד״ר דנה דמו",
        aiLine: "*נוצר על ידי בינה מלאכותית. מקור: הקלטת הפגישה",
      },
    });
    expect(JSON.stringify(result)).not.toContain("נועה דמו");
    expect(JSON.stringify(result)).not.toContain("patient-1");
  });

  it("leaves out the therapist's name when the session has none, rather than inventing one", async () => {
    activeToken = tokenWithoutTherapist;
    serve([note()]);
    const result = await downloadPatientSummaryAction(NOTE_ID);
    if (!result.ok) throw new Error("expected a summary");
    expect(result.doc.details).toEqual([{ label: "תאריך הסיכום", value: "7 בדצמבר 2026" }]);
    expect(result.doc.signature).toBeNull();
  });

  it("numbers the file of a day with more than one shared summary", async () => {
    serve([note({ note_id: OTHER_ID, created_at: "2026-12-07T08:00:00+00:00" }), note()]);
    const result = await downloadPatientSummaryAction(NOTE_ID);
    if (!result.ok) throw new Error("expected a summary");
    expect(result.fileName).toBe("therabrief-summary-2026-12-07-2.pdf");
  });

  it("is not found for a note that is not in the patient's published list (unpublished or a draft)", async () => {
    serve([]);
    expect(await downloadPatientSummaryAction(NOTE_ID)).toEqual({ ok: false, message: NOT_FOUND });
  });

  it("is not found for another patient's note, even with the same id in the list", async () => {
    serve([note({ patient_id: "patient-2" })]);
    expect(await downloadPatientSummaryAction(NOTE_ID)).toEqual({ ok: false, message: NOT_FOUND });
  });

  it("is not found for a PDF, and for an id that is not a note id", async () => {
    serve([note({ type: "pdf" })]);
    expect(await downloadPatientSummaryAction(NOTE_ID)).toEqual({ ok: false, message: NOT_FOUND });
    serve([note()]);
    expect(await downloadPatientSummaryAction("not-an-id")).toEqual({ ok: false, message: NOT_FOUND });
  });

  it("reads only the patient's own published list, with the patient's token", async () => {
    serve([note()]);
    await downloadPatientSummaryAction(NOTE_ID);
    expect(fetchMock).toHaveBeenCalledOnce();
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("http://records.test:8002/patients/patient-1/notes");
    expect(init.headers.Authorization).toBe(`Bearer ${token}`);
  });

  it("shows a fixed message when the records service fails, never its body", async () => {
    serve([], 500);
    const result = await downloadPatientSummaryAction(NOTE_ID);
    expect(result).toEqual({ ok: false, message: LOAD_FAILED });
    expect(JSON.stringify(result)).not.toContain("internal");
  });

  it("a 401 sends the user to /login", async () => {
    serve([], 401);
    await expect(downloadPatientSummaryAction(NOTE_ID)).rejects.toMatchObject({ url: "/login?error=expired" });
  });

  // Named: clinical text is never written to a log.
  it("never passes note text to the console", async () => {
    serve([note()]);
    await downloadPatientSummaryAction(NOTE_ID);
    for (const spy of consoleSpies) expect(spy).not.toHaveBeenCalled();
  });
});
