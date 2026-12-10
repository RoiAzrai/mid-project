// The therapist's download of one approved summary: what it returns, and what it refuses. Only fetch is fake.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { signToken } from "../../../../lib/tokens";
import { jsonResponse, Redirect, TEST_ENV, TEST_TOKEN_SETTINGS } from "../../../../test/env";

const token = signToken({ role: "therapist", therapistId: "therapist-demo", displayName: "דנה דמו" }, TEST_TOKEN_SETTINGS);
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => ({ name: "tb_session", value: token }) }) }));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw new Redirect(url);
  },
}));

const { downloadTherapistSummaryAction } = await import("./summary-actions");

const NOTE_ID = "20261207T080000000000Z-0123456789abcdef";
const OTHER_ID = "20261207T120000000000Z-aaaaaaaaaaaaaaaa";
const SLOT = "2026-12-07T08:00:00Z";
const PATIENT = { patient_id: "patient-1", display_name: "נועה דמו", gender: "female", treatment_approaches: [], focus_topics: [], index_event: null };
const note = (over: object = {}) => ({
  note_id: NOTE_ID,
  patient_id: "patient-1",
  type: "written",
  status: "approved",
  text: "SUMMARY-TEXT\nשורה שנייה",
  homework: "HOMEWORK-ONE\nHOMEWORK-TWO",
  s3_key: null,
  published: false,
  created_at: "2026-12-07T09:00:00+00:00",
  updated_at: "2026-12-07T09:00:00+00:00",
  appointment_id: null,
  attempt: null,
  failed_stage: null,
  error_code: null,
  files_deleted_at: null,
  edited_at: null,
  ...over,
});

const NOT_FOUND = "הסיכום לא נמצא. הנתונים עודכנו.";
const PATIENT_MISSING = "המטופל/ת לא נמצא/ה";
const GENERIC = "אירעה שגיאה. נסו שוב.";

let fetchMock: ReturnType<typeof vi.fn>;
let consoleSpies: ReturnType<typeof vi.spyOn>[];
/** Serves the patient, the one note asked for, and the patient's notes list. */
const serve = ({ notes = [note()], asked = note(), patient = PATIENT, status = 200 }: { notes?: object[]; asked?: object | null; patient?: unknown; status?: number } = {}) =>
  fetchMock.mockImplementation(async (url: string) => {
    if (url.endsWith(`/notes/${NOTE_ID}`)) return asked ? jsonResponse(asked) : jsonResponse({ detail: "Not Found" }, 404);
    if (url.endsWith("/notes")) return status === 200 ? jsonResponse(notes) : jsonResponse({ detail: "internal patient-1" }, status);
    return status === 200 ? jsonResponse(patient) : jsonResponse({ detail: "Forbidden" }, status);
  });

beforeEach(() => {
  for (const [key, value] of Object.entries(TEST_ENV)) vi.stubEnv(key, value);
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
  consoleSpies = (["log", "info", "warn", "error", "debug", "trace", "dir", "table"] as const).map((method) => vi.spyOn(console, method));
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("the therapist's summary download", () => {
  it("returns an approved written summary with the patient, the therapist from the session, and a date-only file name", async () => {
    serve();
    const result = await downloadTherapistSummaryAction("patient-1", NOTE_ID);
    expect(result).toMatchObject({
      ok: true,
      fileName: "therabrief-summary-2026-12-07.pdf",
      doc: { title: "TheraBrief-summary-2026-12-07", badge: "מאושר", signature: "דנה דמו" },
    });
    if (!result.ok) throw new Error("expected a summary");
    expect(result.doc.details).toEqual([
      { label: "מטופל/ת", value: "נועה דמו" },
      { label: "מטפל/ת", value: "דנה דמו" },
      { label: "תאריך הסיכום", value: "7 בדצמבר 2026" },
    ]);
    expect(result.doc.paragraphs).toEqual(["SUMMARY-TEXT", "שורה שנייה"]);
    expect(result.doc.tasks).toEqual(["HOMEWORK-ONE", "HOMEWORK-TWO"]);
    expect(JSON.stringify(result)).not.toContain("patient-1");
  });

  it("dates an appointment-linked recording by its appointment, with the time left to right", async () => {
    const recording = note({ type: "audio", appointment_id: SLOT, homework: null });
    serve({ notes: [recording], asked: recording });
    const result = await downloadTherapistSummaryAction("patient-1", NOTE_ID);
    if (!result.ok) throw new Error("expected a summary");
    expect(result.doc.details.at(-2)).toEqual({ label: "תאריך הפגישה", value: "7 בדצמבר 2026" });
    expect(result.doc.details.at(-1)).toEqual({ label: "שעת הפגישה", value: "10:00", ltr: true });
    expect(result.doc.tasks).toEqual([]);
  });

  it("numbers the file of a day with more than one approved summary, the earliest as 1", async () => {
    const earlier = note({ note_id: OTHER_ID, created_at: "2026-12-07T08:00:00+00:00" });
    const later = note();
    serve({ notes: [later, earlier], asked: later });
    const result = await downloadTherapistSummaryAction("patient-1", NOTE_ID);
    if (!result.ok) throw new Error("expected a summary");
    expect(result.fileName).toBe("therabrief-summary-2026-12-07-2.pdf");
  });

  it("does not count a draft in the numbering of a day", async () => {
    const draft = note({ note_id: OTHER_ID, status: "draft", created_at: "2026-12-07T08:00:00+00:00" });
    serve({ notes: [note(), draft] });
    const result = await downloadTherapistSummaryAction("patient-1", NOTE_ID);
    if (!result.ok) throw new Error("expected a summary");
    expect(result.fileName).toBe("therabrief-summary-2026-12-07.pdf");
  });

  it("refuses a draft, a PDF, another patient's note and an unknown note, all as not found", async () => {
    for (const over of [{ status: "draft" }, { type: "pdf" }, { patient_id: "patient-2" }]) {
      serve({ asked: note(over) });
      expect(await downloadTherapistSummaryAction("patient-1", NOTE_ID)).toEqual({ ok: false, message: NOT_FOUND });
    }
    serve({ asked: null });
    expect(await downloadTherapistSummaryAction("patient-1", NOTE_ID)).toEqual({ ok: false, message: NOT_FOUND });
  });

  it("refuses an id that is not a note id or a patient id, without calling the service", async () => {
    expect(await downloadTherapistSummaryAction("patient-1", "not-an-id")).toEqual({ ok: false, message: NOT_FOUND });
    expect(await downloadTherapistSummaryAction("a/b", NOTE_ID)).toEqual({ ok: false, message: NOT_FOUND });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("refuses another therapist's patient the way the patient screens do (403)", async () => {
    serve({ status: 403 });
    expect(await downloadTherapistSummaryAction("patient-1", NOTE_ID)).toEqual({ ok: false, message: PATIENT_MISSING });
  });

  it("shows a fixed message when the records service fails, never its body", async () => {
    serve({ status: 500 });
    const result = await downloadTherapistSummaryAction("patient-1", NOTE_ID);
    expect(result).toEqual({ ok: false, message: GENERIC });
    expect(JSON.stringify(result)).not.toContain("internal");
  });

  it("sends the therapist's token to the records service and nothing else", async () => {
    serve();
    await downloadTherapistSummaryAction("patient-1", NOTE_ID);
    for (const [url, init] of fetchMock.mock.calls) {
      expect(url).toMatch(/^http:\/\/records\.test:8002\/patients\/patient-1/);
      expect(init.headers.Authorization).toBe(`Bearer ${token}`);
    }
  });

  it("a 401 sends the user to /login", async () => {
    serve({ status: 401 });
    await expect(downloadTherapistSummaryAction("patient-1", NOTE_ID)).rejects.toMatchObject({ url: "/login?error=expired" });
  });

  // Named: clinical text is never written to a log.
  it("never passes note text to the console", async () => {
    serve();
    await downloadTherapistSummaryAction("patient-1", NOTE_ID);
    for (const spy of consoleSpies) expect(spy).not.toHaveBeenCalled();
  });
});
