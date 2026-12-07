import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { currentHref, NAV } from "../../../../lib/nav";
import { signToken } from "../../../../lib/tokens";
import { jsonResponse, Redirect, TEST_ENV, TEST_TOKEN_SETTINGS } from "../../../../test/env";

const token = signToken({ role: "therapist", therapistId: "therapist-demo", displayName: "דנה דמו" }, TEST_TOKEN_SETTINGS);
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => ({ name: "tb_session", value: token }) }) }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: () => {} }),
  redirect: (url: string) => {
    throw new Redirect(url);
  },
}));

const pageModule = await import("./page");
const newModule = await import("./new/page");
const Page = pageModule.default;
const render = async (id = "patient-1") => renderToStaticMarkup(await Page({ params: Promise.resolve({ id }) }));

const MISSING = "המטופל/ת לא נמצא/ה";
const GENERIC = "אירעה שגיאה. נסו שוב.";
const EMPTY = "אין סיכומים עדיין";
const side = { granted: false, updated_at: null };
const PATIENT = {
  patient_id: "patient-1",
  display_name: "נועה דמו",
  treatment_approaches: [],
  focus_topics: [],
  index_event: "SECRET-EVENT",
  consent: { patient: side, therapist: side },
};
const note = (over: object = {}) => ({
  note_id: "20261207T080000000000Z-0123456789abcdef",
  patient_id: "patient-1",
  type: "written",
  status: "approved",
  text: "תוכן לדוגמה",
  homework: "משימה לדוגמה",
  s3_key: null,
  published: false,
  created_at: "2026-12-07T08:00:00+00:00",
  updated_at: "2026-12-07T08:00:00+00:00",
  ...over,
});
const file = (type: "pdf" | "audio") => note({ type, status: "uploaded", text: null, homework: null, s3_key: `${type}/SECRET-KEY` });

let fetchMock: ReturnType<typeof vi.fn>;
const serve = (notes: unknown, patient: unknown = PATIENT) =>
  fetchMock.mockImplementation(async (url: string) => jsonResponse(url.endsWith("/notes") ? notes : patient));

beforeEach(() => {
  for (const [key, value] of Object.entries(TEST_ENV)) vi.stubEnv(key, value);
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("the patient page", () => {
  it("reads that patient and their notes with the therapist's token, on every request", async () => {
    serve([]);
    await render();
    expect(fetchMock.mock.calls.map(([url]) => url).sort()).toEqual([
      "http://records.test:8002/patients/patient-1",
      "http://records.test:8002/patients/patient-1/notes",
    ]);
    for (const [, init] of fetchMock.mock.calls) expect(init.headers.Authorization).toBe(`Bearer ${token}`);
    expect(pageModule.dynamic).toBe("force-dynamic");
    expect(Object.keys(pageModule).sort()).toEqual(["default", "dynamic"]); // no note text in metadata
  });

  it("shows the name, a way back, and one card of notes with a create button and no form", async () => {
    serve([note()]);
    const html = await render();
    expect(html).toMatch(/<h1[^>]*><bdi>נועה דמו<\/bdi><\/h1>/);
    expect(html).toMatch(/<a[^>]*href="\/therapist\/patients"[^>]*>חזרה לרשימת המטופלים<\/a>/);
    expect(html.match(/<section/g)).toHaveLength(1);
    expect(html).toMatch(/<h2[^>]*>סיכומים<\/h2><a[^>]*href="\/therapist\/patients\/patient-1\/new"[^>]*>צור סיכום<\/a>/);
    expect(html).not.toContain("<form");
    expect(html).not.toContain("<textarea");
    expect(html).not.toContain("<input");
    expect(html).not.toContain("<dialog");
    expect(html).not.toContain("SECRET-EVENT");
    expect(html).not.toContain(EMPTY);
  });

  it("gives each note a row: date, time, type and status, collapsed", async () => {
    serve([note()]);
    const html = await render();
    expect(html).toMatch(/סיכום מתאריך 7 בדצמבר 2026, (<!-- -->)?<bdi dir="ltr">10:00<\/bdi>/);
    expect(html).toContain("כתוב · מאושר");
    expect(html).toMatch(/aria-expanded="false"/);
    expect(html).toMatch(/<div[^>]*hidden=""[^>]*><p dir="auto"[^>]*>תוכן לדוגמה/);
    expect(html).toContain("משימה לדוגמה");
  });

  it("lists the newest note first", async () => {
    serve([note(), note({ note_id: "20261208T080000000000Z-0123456789abcdef", created_at: "2026-12-08T08:00:00+00:00" })]);
    const html = await render();
    expect(html.indexOf("8 בדצמבר")).toBeLessThan(html.indexOf("7 בדצמבר"));
    expect(html.match(/<li/g)).toHaveLength(2);
  });

  it("says so when there are no notes, and still offers to create one", async () => {
    serve([]);
    const html = await render();
    expect(html).toContain(EMPTY);
    expect(html).toContain(">צור סיכום</a>");
  });

  // Named: a PDF or audio note never shows a share button.
  it.each(["pdf", "audio"] as const)("a %s note never shows a share button", async (type) => {
    serve([file(type), { ...file(type), note_id: "20261208T080000000000Z-0123456789abcdef", published: true }]);
    const html = await render();
    expect(html).not.toContain("שיתוף");
    expect(html).not.toContain("SECRET-KEY");
  });

  it("offers sharing for a private written note, and unsharing for a shared one", async () => {
    serve([note()]);
    const unshared = await render();
    expect(unshared).toContain(">שיתוף עם המטופל/ת</button>");
    expect(unshared).toContain("פרטי");
    expect(unshared).not.toContain("שותף");
    serve([note({ published: true })]);
    const shared = await render();
    expect(shared).toContain("שותף</span>");
    expect(shared).toContain(">ביטול השיתוף</button>");
    expect(shared).not.toContain(">שיתוף עם המטופל/ת</button>");
  });

  it("offers no file upload", async () => {
    serve([note()]);
    const html = await render();
    expect(html).not.toContain("העלאה");
    expect(html).not.toContain("קובץ");
  });

  it("shows the fixed text for an unknown or another therapist's patient (403)", async () => {
    fetchMock.mockImplementation(async () => jsonResponse({ detail: "Forbidden" }, 403));
    const html = await render();
    expect(html).toContain(MISSING);
    expect(html).toContain('role="alert"');
    expect(html).not.toContain("צור סיכום");
    expect(html).not.toContain("Forbidden");
  });

  it("does not call the service for a malformed id", async () => {
    expect(await render("a%2Fb")).toContain(MISSING);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  // Named: no raw service body is ever rendered.
  it.each([404, 409, 422, 500])("never renders a raw service body (%i)", async (status) => {
    fetchMock.mockImplementation(async () => jsonResponse({ detail: "RAW-BODY" }, status));
    const html = await render();
    expect(html).toContain(GENERIC);
    expect(html).not.toContain("RAW-BODY");
    expect(html).not.toContain(EMPTY);
  });

  it("shows the load error when only the notes call fails or is malformed", async () => {
    serve([{ text: "RAW-BODY" }]);
    const html = await render();
    expect(html).toContain(GENERIC);
    expect(html).not.toContain("RAW-BODY");
  });

  it("401 sends the user to /login", async () => {
    fetchMock.mockImplementation(async () => jsonResponse({}, 401));
    await expect(render()).rejects.toMatchObject({ url: "/login?error=expired" });
  });

  it("keeps the patients item current in the sidebar", () => {
    expect(currentHref("/therapist/patients/patient-1", NAV.therapist)).toBe("/therapist/patients");
  });

  it("keeps line breaks and wraps long text, and never injects HTML or logs", () => {
    const css = readFileSync(new URL("./patient.module.css", import.meta.url), "utf8");
    expect(css).toMatch(/\.text \{[^}]*white-space: pre-wrap;[^}]*overflow-wrap: anywhere;/);
    for (const name of ["./page.tsx", "./load-patient.ts", "./PatientTitle.tsx", "./SuccessDialog.tsx", "./TherapistNoteList.tsx", "./new/page.tsx", "./new/NoteForm.tsx"]) {
      const source = readFileSync(new URL(name, import.meta.url), "utf8");
      expect(source).not.toContain("dangerouslySetInnerHTML");
      expect(source).not.toContain("console.");
    }
  });
});

describe("the new note page", () => {
  const renderNew = async (id = "patient-1") => renderToStaticMarkup(await newModule.default({ params: Promise.resolve({ id }) }));

  it("shows the title, the patient name, both fields, save and cancel", async () => {
    fetchMock.mockImplementation(async () => jsonResponse(PATIENT));
    const html = await renderNew();
    expect(html).toMatch(/<h1[^>]*>סיכום חדש<\/h1>/);
    expect(html).toContain("<bdi>נועה דמו</bdi>");
    expect(html.match(/<textarea/g)).toHaveLength(2);
    expect(html).toContain(">שמירת הסיכום</button>");
    expect(html).toMatch(/<a[^>]*href="\/therapist\/patients\/patient-1"[^>]*>ביטול<\/a>/);
    expect(html).not.toContain("<input");
    expect(html).not.toContain("SECRET-EVENT");
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual(["http://records.test:8002/patients/patient-1"]); // no notes are read
    expect(newModule.dynamic).toBe("force-dynamic");
    expect(Object.keys(newModule).sort()).toEqual(["default", "dynamic"]);
  });

  it("shows the fixed error for an unknown patient (403), and no form", async () => {
    fetchMock.mockImplementation(async () => jsonResponse({ detail: "Forbidden" }, 403));
    const html = await renderNew();
    expect(html).toContain(MISSING);
    expect(html).not.toContain("<textarea");
    expect(html).not.toContain("Forbidden");
  });

  it("does not call the service for a malformed id", async () => {
    expect(await renderNew("a%2Fb")).toContain(MISSING);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([404, 500])("never renders a raw service body (%i)", async (status) => {
    fetchMock.mockImplementation(async () => jsonResponse({ detail: "RAW-BODY" }, status));
    const html = await renderNew();
    expect(html).toContain(GENERIC);
    expect(html).not.toContain("RAW-BODY");
  });

  it("401 sends the user to /login", async () => {
    fetchMock.mockImplementation(async () => jsonResponse({}, 401));
    await expect(renderNew()).rejects.toMatchObject({ url: "/login?error=expired" });
  });
});
