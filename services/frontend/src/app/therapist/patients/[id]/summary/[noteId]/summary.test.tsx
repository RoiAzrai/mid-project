// The printable summary: what it shows, when it refuses, and the print button. Only fetch is fake.
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { signToken } from "../../../../../../lib/tokens";
import { jsonResponse, TEST_ENV, TEST_TOKEN_SETTINGS } from "../../../../../../test/env";
import { mount } from "../../../../../../test/mini-react";

const token = signToken({ role: "therapist", therapistId: "therapist-demo", displayName: "דנה דמו" }, TEST_TOKEN_SETTINGS);
vi.mock("react", async (original) => ({ ...(await original<typeof import("react")>()), ...(await import("../../../../../../test/mini-react")).hooks }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => ({ name: "tb_session", value: token }) }) }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {} }), redirect: () => {} }));
vi.mock("next/link", () => ({ default: (props: object) => <a {...props} /> }));

const pageModule = await import("./page");
const { PrintSummary } = await import("../../../../../../components/summary/PrintSummary");
const Page = pageModule.default;

const NOTE_ID = "20261207T080000000000Z-0123456789abcdef";
const APPOINTMENT = "2026-12-07T08:00:00Z";
const render = async (noteId = NOTE_ID, id = "patient-1") =>
  renderToStaticMarkup(await Page({ params: Promise.resolve({ id, noteId }) }));

const MISSING = "הסיכום לא נמצא. הנתונים עודכנו.";
const PATIENT_MISSING = "המטופל/ת לא נמצא/ה";
const GENERIC = "אירעה שגיאה. נסו שוב.";
const PATIENT = { patient_id: "patient-1", display_name: "נועה דמו", gender: "female", treatment_approaches: [], focus_topics: [], index_event: null };
const note = (over: object = {}) => ({
  note_id: NOTE_ID,
  patient_id: "patient-1",
  type: "audio",
  status: "approved",
  text: "סיכום הפגישה\nשורה שנייה",
  homework: "לכתוב יומן\nלנשום",
  s3_key: "audio/SECRET-KEY.m4a",
  published: false,
  created_at: "2026-12-07T09:00:00+00:00",
  updated_at: "2026-12-07T09:00:00+00:00",
  appointment_id: APPOINTMENT,
  attempt: 1,
  failed_stage: null,
  error_code: null,
  files_deleted_at: null,
  ...over,
});

let fetchMock: ReturnType<typeof vi.fn>;
const serve = (note: unknown, { patient = PATIENT, status = 200 }: { patient?: unknown; status?: number } = {}) =>
  fetchMock.mockImplementation(async (url: string) => {
    if (url.includes("/notes/")) return status === 200 ? jsonResponse(note) : jsonResponse({ detail: "Not found" }, status);
    return jsonResponse(patient);
  });

beforeEach(() => {
  for (const [key, value] of Object.entries(TEST_ENV)) vi.stubEnv(key, value);
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("the printable summary", () => {
  it("shows every section of an approved summary, details first and the therapist's name at the end", async () => {
    serve(note());
    const html = await render();
    expect(html).toContain("סיכום פגישה");
    expect(html).toContain("מאושר");
    expect(html).toContain("<dd>נועה דמו</dd>"); // patient
    expect(html).toContain("<dd>דנה דמו</dd>"); // therapist, from the session
    expect(html).toContain("תאריך הפגישה"); // linked to an appointment
    expect(html).toContain("<bdi dir=\"ltr\">10:00</bdi>"); // 08:00 UTC is 10:00 in Asia/Jerusalem in December
    expect(html).toContain("סיכום הפגישה");
    expect(html).toContain("שורה שנייה");
    expect(html).toContain("משימות להמשך");
    expect(html).toContain("לכתוב יומן");
    expect(html).toContain("נתוני דמה בלבד");
    expect(html).toContain("<svg");
    // Order: details, summary, tasks, therapist's name, footer.
    const at = (text: string) => html.indexOf(text);
    expect(at("<dt>מטופל/ת</dt>")).toBeLessThan(at("סיכום הפגישה"));
    expect(at("סיכום הפגישה")).toBeLessThan(at("משימות להמשך"));
    expect(at("משימות להמשך")).toBeLessThan(at("המטפל/ת:"));
    expect(at("המטפל/ת:")).toBeLessThan(at("נתוני דמה בלבד"));
  });

  it("hides the tasks section when there is no homework", async () => {
    serve(note({ homework: null }));
    const html = await render();
    expect(html).toContain("סיכום הפגישה");
    expect(html).not.toContain("משימות להמשך");
  });

  it("dates a written summary by when it was written, with no time", async () => {
    serve(note({ type: "written", appointment_id: null, homework: null }));
    const html = await render();
    expect(html).toContain("תאריך הסיכום");
    expect(html).not.toContain("שעת הפגישה");
  });

  it("says not found for a draft, a PDF, a note of another patient, and a note that does not exist", async () => {
    for (const over of [{ status: "draft" }, { type: "pdf", status: "approved" }, { patient_id: "patient-2" }]) {
      serve(note(over));
      expect(await render()).toContain(MISSING);
    }
    serve({}, { status: 404 });
    expect(await render()).toContain(MISSING);
    expect(await render("not-an-id")).toContain(MISSING);
  });

  it("refuses another therapist's patient the way the patient screens do", async () => {
    serve({}, { status: 403 });
    const html = await render(NOTE_ID, "patient-2");
    expect(html).toContain(PATIENT_MISSING);
    expect(html).not.toContain("סיכום פגישה");
  });

  it("shows a fixed message when the records service fails, never its body", async () => {
    serve({}, { status: 500 });
    const html = await render();
    expect(html).toContain(GENERIC);
    expect(html).not.toContain("Not found");
  });

  it("reads the note and the patient through the records service with the therapist's token", async () => {
    serve(note());
    await render();
    const urls = fetchMock.mock.calls.map(([url]) => url as string).sort();
    expect(urls).toEqual([
      `http://records.test:8002/patients/patient-1`,
      `http://records.test:8002/patients/patient-1/notes/${NOTE_ID}`,
    ]);
    for (const [, init] of fetchMock.mock.calls) expect(init.headers.Authorization).toBe(`Bearer ${token}`);
  });

  it("has a print button and no form", async () => {
    serve(note());
    const html = await render();
    expect(html).toContain("הדפסה או שמירה כ-PDF");
    expect(html).not.toContain("<form");
  });

  it("titles the document with the day only, never the patient's name", async () => {
    serve(note());
    const metadata = await pageModule.generateMetadata({ params: Promise.resolve({ id: "patient-1", noteId: NOTE_ID }) });
    expect(metadata).toEqual({ title: "TheraBrief-summary-2026-12-07" });
    expect(JSON.stringify(metadata)).not.toContain("נועה");
  });
});

describe("the print button", () => {
  it("opens the browser's print dialog when clicked", () => {
    const print = vi.fn();
    vi.stubGlobal("window", { print });
    mount(<PrintSummary />).click("הדפסה או שמירה כ-PDF");
    expect(print).toHaveBeenCalledTimes(1);
    vi.unstubAllGlobals();
  });
});
