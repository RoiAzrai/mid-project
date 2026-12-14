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
const PATIENT = {
  patient_id: "patient-1",
  display_name: "נועה דמו",
  gender: "female",
  treatment_approaches: [],
  focus_topics: [],
  index_event: "SECRET-EVENT",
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
  appointment_id: null,
  attempt: null,
  failed_stage: null,
  error_code: null,
  files_deleted_at: null,
  edited_at: null,
  ...over,
});
const file = (type: "pdf" | "audio") => note({ type, status: "uploaded", text: null, homework: null, s3_key: `${type}/SECRET-KEY` });

let fetchMock: ReturnType<typeof vi.fn>;
const noBrief = () => jsonResponse({ detail: "No brief saved" }, 404);
const serve = (notes: unknown, patient: unknown = PATIENT) =>
  fetchMock.mockImplementation(async (url: string) =>
    url.endsWith("/brief")
      ? noBrief()
      : jsonResponse(url.includes("/slots") ? [] : url.endsWith("/consents") ? {} : url.endsWith("/notes") ? notes : patient),
  );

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
  it("shows the patient's avatar before the name in the header", async () => {
    serve([]);
    const html = await render();
    expect(html.indexOf('aria-label="מטופלת"')).toBeGreaterThan(-1);
    expect(html.indexOf('aria-label="מטופלת"')).toBeLessThan(html.indexOf("<bdi>נועה דמו</bdi>"));
  });

  it("reads that patient, their saved brief, consents and notes and the therapist's slots, on every request", async () => {
    serve([]);
    await render();
    const urls = fetchMock.mock.calls.map(([url]) => url as string).sort();
    expect(urls[0]).toBe("http://appointments.test:8001/slots"); // upcoming ones too
    expect(urls.slice(1)).toEqual([
      "http://records.test:8002/patients/patient-1",
      "http://records.test:8002/patients/patient-1/brief",
      "http://records.test:8002/patients/patient-1/consents",
      "http://records.test:8002/patients/patient-1/notes",
    ]);
    for (const [, init] of fetchMock.mock.calls) expect(init.headers.Authorization).toBe(`Bearer ${token}`);
    expect(pageModule.dynamic).toBe("force-dynamic");
    expect(Object.keys(pageModule).sort()).toEqual(["default", "dynamic"]); // no note text in metadata
  });

  it("shows the name, a way back, and the brief, recordings and notes cards with no form", async () => {
    serve([note()]);
    const html = await render();
    expect(html).toMatch(/<h1[^>]*><bdi>נועה דמו<\/bdi><\/h1>/);
    expect(html).toMatch(/<a[^>]*href="\/therapist\/patients"[^>]*>חזרה לרשימת המטופלים<\/a>/);
    expect(html.match(/<section/g)).toHaveLength(3); // brief, recordings, notes
    // The recordings section is a heading with the number of appointments (none here), then a card each.
    expect(html).toMatch(/<h2[^>]*><span>פגישות והקלטות<\/span><span[^>]*>0 פגישות<\/span><\/h2>/);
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

  // Named: a PDF or an unapproved recording never shows a share button.
  it.each(["pdf", "audio"] as const)("a %s upload never shows a share button", async (type) => {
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

  it("offers no file upload when no appointment is booked", async () => {
    serve([note()]);
    const html = await render();
    expect(html).not.toContain('type="file"');
    expect(html).toContain("אין פגישות להצגה");
  });

  const STARTED = {
    slot_id: "2026-12-01T08:00:00Z",
    start_time: "2026-12-01T08:00:00Z",
    end_time: "2026-12-01T08:50:00Z",
    status: "booked",
    published: true,
    patient_id: "patient-1",
  };
  const both = { patient: true, therapist: true, locked: false };
  const serveSlots = (slots: unknown, notes: unknown, consents: unknown = { [STARTED.slot_id]: both }) =>
    fetchMock.mockImplementation(async (url: string) =>
      url.endsWith("/brief")
        ? noBrief()
        : jsonResponse(url.includes("/slots") ? slots : url.endsWith("/consents") ? consents : url.endsWith("/notes") ? notes : PATIENT),
    );

  it("offers an upload for a booked appointment, only for the audio types", async () => {
    serveSlots([STARTED], []);
    const html = await render();
    expect(html).toContain('type="file"');
    expect(html).toContain('accept=".mp3,.m4a,.wav,.webm,.ogg,.amr"');
    expect(html).not.toMatch(/<button[^>]*disabled=""[^>]*>העלאת ההקלטה/);
  });

  it.each(["patient", "therapist"])("blocks the upload while the %s has not consented", async (side) => {
    serveSlots([STARTED], [], { [STARTED.slot_id]: { ...both, [side]: false } });
    const html = await render();
    expect(html).toContain("נדרשת הסכמה להקלטה משני הצדדים");
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>העלאת ההקלטה/);
  });

  it("gives an upcoming appointment a consent control and a disabled upload", async () => {
    const start = "2099-01-05T08:00:00Z";
    serveSlots([{ ...STARTED, slot_id: start, start_time: start, end_time: "2099-01-05T08:50:00Z" }], [], {});
    const html = await render();
    expect(html).toContain(">אני מסכים/ה להקלטה</button>");
    expect(html).toContain("נדרשת הסכמה להקלטה משני הצדדים");
    expect(html).toMatch(/<input type="file"[^>]*disabled=""/);
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>העלאת ההקלטה/);
  });

  // Named: no status of a recording breaks the page, and a written note stays readable beside it.
  it.each([
    ["uploaded", "ההעלאה לא הושלמה"],
    ["transcribing", "בתמלול"],
    ["summarizing", "בסיכום"],
    ["draft", "מוכן לעיון"],
    ["approved", "מאושר"],
    ["failed", "העיבוד נכשל"],
    ["withdrawn", "בוטל"],
  ])("shows a recording that is %s beside the written notes", async (status, words) => {
    const recording = { ...file("audio"), note_id: "20261201T090000000000Z-0123456789abcdef", status, appointment_id: STARTED.slot_id, attempt: 1 };
    serveSlots([STARTED], [note(), recording]);
    const html = await render();
    expect(html).toContain(words);
    expect(html).toContain("כתוב · מאושר");
    expect(html).not.toContain("SECRET-KEY");
    expect(html).not.toContain("<audio"); // asked for on demand
  });

  it("keeps the notes and the recordings when the appointments cannot be loaded", async () => {
    const recording = { ...file("audio"), status: "draft", appointment_id: STARTED.slot_id };
    fetchMock.mockImplementation(async (url: string) =>
      url.includes("/slots")
        ? jsonResponse({ detail: "RAW-BODY" }, 500)
        : url.endsWith("/brief")
          ? noBrief()
          : jsonResponse(url.endsWith("/consents") ? {} : url.endsWith("/notes") ? [note(), recording] : PATIENT),
    );
    const html = await render();
    expect(html).toContain("לא הצלחנו לטעון את הפגישות");
    // Named: the failed load is outside every card, so it shows without opening one.
    expect(html.indexOf("לא הצלחנו לטעון את הפגישות")).toBeLessThan(html.indexOf("<details"));
    expect(html).toContain("מוכן לעיון");
    expect(html).toContain("תוכן לדוגמה");
    expect(html).not.toContain("RAW-BODY");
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
    for (const name of ["./page.tsx", "./load-patient.ts", "./PatientTitle.tsx", "./SuccessDialog.tsx", "./TherapistNoteList.tsx", "./new/page.tsx", "./new/NoteForm.tsx", "./Recordings.tsx", "./recording-actions.ts", "./BriefSection.tsx", "./brief-actions.ts"]) {
      const source = readFileSync(new URL(name, import.meta.url), "utf8");
      expect(source).not.toContain("dangerouslySetInnerHTML");
      expect(source).not.toContain("console.");
    }
  });
});

describe("the new note page", () => {
  // From a link with the meeting (the tasks card or Togepy): the meeting must be one of this patient's.
  const MEETING = "2026-12-07T08:00:00Z";
  const SLOT = { slot_id: MEETING, start_time: MEETING, end_time: MEETING, status: "booked", published: true, patient_id: "patient-1" };
  const serveNew = () =>
    fetchMock.mockImplementation(async (url: string) => (url.includes("/slots") ? jsonResponse([SLOT]) : url.endsWith("/notes") ? jsonResponse([]) : jsonResponse(PATIENT)));
  const renderNew = async (id = "patient-1") =>
    renderToStaticMarkup(await newModule.default({ params: Promise.resolve({ id }), searchParams: Promise.resolve({ appointment: MEETING }) }));

  it("shows the title, the patient name, both fields, save and cancel", async () => {
    serveNew();
    const html = await renderNew();
    expect(html).toMatch(/<h1[^>]*>סיכום חדש<\/h1>/);
    expect(html).toContain("<bdi>נועה דמו</bdi>");
    expect(html.match(/<textarea/g)).toHaveLength(2);
    expect(html).toContain(">שמירת הסיכום</button>");
    expect(html).toMatch(/<a[^>]*href="\/therapist\/patients\/patient-1"[^>]*>ביטול<\/a>/);
    expect(html).not.toContain("<input");
    expect(html).not.toContain("SECRET-EVENT");
    expect(html).toContain("סיכום לפגישה");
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
