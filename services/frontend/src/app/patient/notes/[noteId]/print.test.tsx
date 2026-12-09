// The patient's printable summary: their own published notes only, and only what the list shows. Only fetch is fake.
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { signToken } from "../../../../lib/tokens";
import { jsonResponse, Redirect, TEST_ENV, TEST_TOKEN_SETTINGS } from "../../../../test/env";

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
vi.mock("next/link", () => ({ default: (props: object) => <a {...props} /> }));

const pageModule = await import("./page");
const Page = pageModule.default;

const NOTE_ID = "20261207T080000000000Z-0123456789abcdef";
const NOT_FOUND = "הסיכום לא נמצא.";
const LOAD_FAILED = "לא הצלחנו לטעון את הסיכומים. נסו שוב בעוד רגע.";
const note = (over: object = {}) => ({
  note_id: NOTE_ID,
  patient_id: "patient-1",
  type: "audio",
  text: "סיכום השיחה\nשורה שנייה",
  homework: "לכתוב יומן\nלנשום",
  created_at: "2026-12-07T09:00:00+00:00",
  ...over,
});
const render = async (noteId = NOTE_ID) => renderToStaticMarkup(await Page({ params: Promise.resolve({ noteId }) }));
const serve = (notes: unknown) =>
  fetchMock.mockImplementation(async () => jsonResponse(notes));

let fetchMock: ReturnType<typeof vi.fn>;
let consoleSpies: ReturnType<typeof vi.spyOn>[];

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

describe("the patient's printable summary", () => {
  it("shows an own published summary with its date, text, homework and the therapist's name", async () => {
    serve([note()]);
    const html = await render();
    expect(html).toContain("סיכום פגישה");
    expect(html).toContain("<dd>ד״ר דנה דמו</dd>");
    expect(html).toContain("<dd>7 בדצמבר 2026</dd>");
    expect(html).toContain("סיכום השיחה");
    expect(html).toContain("שורה שנייה");
    expect(html).toContain("משימות להמשך");
    expect(html).toContain("לכתוב יומן");
    expect(html).toContain("המטפל/ת:");
    expect(html).toContain("נתוני דמה בלבד");
    expect(html).toContain("<svg");
    // Order: details, summary, tasks, the therapist's name, footer.
    const at = (text: string) => html.indexOf(text);
    expect(at("סיכום השיחה")).toBeLessThan(at("משימות להמשך"));
    expect(at("משימות להמשך")).toBeLessThan(at("המטפל/ת:"));
    expect(at("המטפל/ת:")).toBeLessThan(at("נתוני דמה בלבד"));
  });

  it("shows nothing the patient does not see on the list: no patient name, no time, no status badge", async () => {
    serve([note({ type: "written" })]);
    const html = await render();
    expect(html).not.toContain("נועה דמו");
    expect(html).not.toContain("שעת הפגישה");
    expect(html).not.toContain("תאריך הפגישה");
    expect(html).not.toContain("מאושר");
    expect(html).not.toContain("0123456789abcdef");
  });

  it("leaves out the therapist's name when the session has none, rather than inventing one", async () => {
    activeToken = tokenWithoutTherapist;
    serve([note()]);
    const html = await render();
    expect(html).toContain("סיכום השיחה");
    expect(html).not.toContain("מטפל/ת");
    expect(html).not.toContain("המטפל/ת:");
  });

  it("hides the tasks section when the summary has no homework", async () => {
    serve([note({ homework: null })]);
    const html = await render();
    expect(html).toContain("סיכום השיחה");
    expect(html).not.toContain("משימות להמשך");
  });

  it("is not found for a note that is not in the patient's published list (unpublished or a draft)", async () => {
    serve([]);
    expect(await render()).toContain(NOT_FOUND);
  });

  it("is not found for another patient's note, even with the same id in the list", async () => {
    serve([note({ patient_id: "patient-2" })]);
    const html = await render();
    expect(html).toContain(NOT_FOUND);
    expect(html).not.toContain("סיכום השיחה");
  });

  it("is not found for a PDF, and for an id that is not a note id", async () => {
    serve([note({ type: "pdf" })]);
    expect(await render()).toContain(NOT_FOUND);
    serve([note()]);
    expect(await render("not-an-id")).toContain(NOT_FOUND);
  });

  it("reads only the patient's own published list with the patient's token", async () => {
    serve([note()]);
    await render();
    expect(fetchMock).toHaveBeenCalledOnce();
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("http://records.test:8002/patients/patient-1/notes");
    expect(init.headers.Authorization).toBe(`Bearer ${token}`);
  });

  it("shows a fixed message when the records service fails, never its body", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ detail: "internal patient-1 detail" }, 500));
    const html = await render();
    expect(html).toContain(LOAD_FAILED);
    expect(html).not.toContain("internal");
  });

  it("a 401 sends the user to /login", async () => {
    fetchMock.mockResolvedValue(jsonResponse({}, 401));
    await expect(render()).rejects.toMatchObject({ url: "/login?error=expired" });
  });

  it("has a print button and no form", async () => {
    serve([note()]);
    const html = await render();
    expect(html).toContain("הדפסה או שמירה כ-PDF");
    expect(html).not.toContain("<form");
  });

  it("titles the document with the day only", async () => {
    serve([note()]);
    const metadata = await pageModule.generateMetadata({ params: Promise.resolve({ noteId: NOTE_ID }) });
    expect(metadata).toEqual({ title: "TheraBrief-summary-2026-12-07" });
  });

  // Named: clinical text is never written to a log.
  it("never passes note text to the console", async () => {
    serve([note()]);
    await render();
    for (const spy of consoleSpies) expect(spy).not.toHaveBeenCalled();
  });
});
