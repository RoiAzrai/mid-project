// The pre-session brief on the patient page. The real page and action run; only fetch is fake.
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { signToken } from "../../../../lib/tokens";
import { jsonResponse, Redirect, TEST_ENV, TEST_TOKEN_SETTINGS } from "../../../../test/env";
import { mount, textOf } from "../../../../test/mini-react";

const therapist = signToken({ role: "therapist", therapistId: "therapist-demo", displayName: "דנה דמו" }, TEST_TOKEN_SETTINGS);
const patient = signToken(
  { role: "patient", patientId: "patient-1", therapistId: "therapist-demo", displayName: "נועה דמו" },
  TEST_TOKEN_SETTINGS,
);
let token = therapist;
const refresh = vi.fn();
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  ...(await import("../../../../test/mini-react")).hooks,
}));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => ({ name: "tb_session", value: token }) }) }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh }),
  redirect: (url: string) => {
    throw new Redirect(url);
  },
}));

const { BriefSection } = await import("./BriefSection");
const { createBriefAction } = await import("./brief-actions");
const { briefView } = await import("../../../../lib/brief");
const { default: Page } = await import("./page");

const NOTE_ID = "20261201T090000000000Z-0123456789abcdef";
const OTHER_ID = "20261124T090000000000Z-0123456789abcdef";
const AI = "http://ai.test:8003/patients/patient-1/brief";
const SAVED = "http://records.test:8002/patients/patient-1/brief";
const LABEL = "הצעה מתוך נוהלי המרפאה, לא אבחנה ולא המלצה טיפולית";
const CREATE = "צור תקציר";
const NONE_YET = "עדיין לא נוצר תקציר";
const NOT_ENOUGH = "אין מספיק מידע ברשומות";
const LOAD_FAILED = "לא הצלחנו לטעון את התקציר השמור";
const CREATE_FAILED = "לא ניתן ליצור תקציר כרגע. נסו שוב בעוד רגע.";

const BRIEF = {
  status: "ok" as const,
  generated_at: "2026-12-08T07:30:00Z",
  prompt_version: "brief-v1",
  record_sentences: [
    { text: "SENTENCE-ONE", sources: [{ note_id: NOTE_ID, note_date: "2026-12-01" }] },
    {
      text: "SENTENCE-TWO",
      sources: [
        { note_id: NOTE_ID, note_date: "2026-12-01" },
        { note_id: OTHER_ID, note_date: "2026-11-24" },
      ],
    },
  ],
  suggestions: [{ text: "SUGGESTION-ONE", sources: [{ doc_id: "DOC-ID", title: "הכנה לפגישה", section: "לפני הפגישה", version: "1.2" }] }],
};
const EMPTY_BRIEF = { ...BRIEF, status: "not_enough_information" as const, record_sentences: [], suggestions: [] };
// What a screen reader says for a source number.
const FIRST = "מקור 1: רשומה מ-1 בדצמבר 2026";
const SECOND = "מקור 2: רשומה מ-24 בנובמבר 2026";
const view = (brief: object = BRIEF) => briefView({ ...BRIEF, ...brief }, "Asia/Jerusalem");

type Props = Parameters<typeof BriefSection>[0];
const open = (over: Partial<Props> = {}) =>
  mount(<BriefSection patientId="patient-1" saved={null} loadFailed={false} noteIds={[NOTE_ID]} {...over} />);
type Screen = ReturnType<typeof mount>;
const alertText = (screen: Screen) => screen.nodes().filter((n) => n.props.role === "alert").map(textOf).join("");
const links = (screen: Screen) => screen.nodes().filter((n) => n.type === "a");
const sourceList = (screen: Screen) =>
  screen.nodes().filter((n) => n.type === "ol" && n.props["aria-label"] === "מקורות").flatMap((n) => n.children);
const done = (screen: Screen) => vi.waitFor(() => expect(screen.find(CREATE)!.props["aria-busy"]).toBe(false));
const create = async (screen: Screen) => {
  screen.click(CREATE);
  await done(screen);
};

let fetchMock: ReturnType<typeof vi.fn>;
const answer = (body: unknown, status = 200) => fetchMock.mockImplementation(async () => jsonResponse(body, status));

beforeEach(() => {
  token = therapist;
  for (const [key, value] of Object.entries(TEST_ENV)) vi.stubEnv(key, value);
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
  refresh.mockClear();
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("the brief section", () => {
  it("joins the sentences into one paragraph, in order, each followed by its source numbers", () => {
    const screen = open({ saved: view(), noteIds: [NOTE_ID, OTHER_ID] });
    const paragraphs = screen.nodes().filter((n) => n.type === "p" && textOf(n).includes("SENTENCE"));
    expect(paragraphs.map(textOf)).toEqual(["SENTENCE-ONE1 SENTENCE-TWO12"]);
    expect(links(screen).slice(0, 3).map((a) => [textOf(a), a.props.href, a.props["aria-label"]])).toEqual([
      ["1", `#note-${NOTE_ID}`, FIRST],
      ["1", `#note-${NOTE_ID}`, FIRST],
      ["2", `#note-${OTHER_ID}`, SECOND],
    ]);
  });

  it("lists each source once under the paragraph, with the same numbers", () => {
    const screen = open({ saved: view(), noteIds: [NOTE_ID, OTHER_ID] });
    expect(screen.text()).toContain("מקורות:");
    expect(sourceList(screen).map(textOf)).toEqual(["1. רשומה מ-1 בדצמבר 2026", "2. רשומה מ-24 בנובמבר 2026"]);
    expect(links(screen).slice(3).map((a) => a.props.href)).toEqual([`#note-${NOTE_ID}`, `#note-${OTHER_ID}`]);
  });

  it("counts sources by note id, not by date: two notes of one day are two sources", () => {
    const sources = [NOTE_ID, OTHER_ID].map((note_id) => ({ note_id, note_date: "2026-12-01" }));
    const screen = open({ saved: view({ record_sentences: [{ text: "SENTENCE-ONE", sources }] }) });
    expect(sourceList(screen).map(textOf)).toEqual(["1. רשומה מ-1 בדצמבר 2026", "2. רשומה מ-1 בדצמבר 2026"]);
  });

  it("has no source list without record sentences", () => {
    expect(open({ saved: view(EMPTY_BRIEF) }).text()).not.toContain("מקורות:");
  });

  it("does not link to a note that is not on the page, and still names it to a screen reader", () => {
    const screen = open({ saved: view(), noteIds: [] });
    expect(links(screen)).toEqual([]);
    expect(screen.text()).toContain("רשומה מ-24 בנובמבר 2026");
    const hidden = screen.nodes().filter((n) => n.props.className === "visually-hidden").map(textOf);
    expect(hidden).toEqual([FIRST, FIRST, SECOND]);
  });

  // Named: a handbook suggestion is labelled and has its document, section and version.
  it("test_suggestion_has_section_version_and_label", () => {
    const screen = open({ saved: view() });
    const box = screen.nodes().find((n) => n.type === "aside")!;
    expect(textOf(box)).toContain(LABEL);
    expect(textOf(box)).toContain("SUGGESTION-ONE");
    expect(textOf(box)).toContain("הכנה לפגישה · לפני הפגישה · גרסה 1.2");
    expect(textOf(box)).not.toContain("SENTENCE-ONE");
    expect(screen.text()).not.toContain("DOC-ID");
  });

  it("has no suggestion box without suggestions", () => {
    const screen = open({ saved: view({ suggestions: [] }) });
    expect(screen.nodes().some((n) => n.type === "aside")).toBe(false);
    expect(screen.text()).not.toContain(LABEL);
  });

  it("says when there is not enough information, and still offers to create", () => {
    const screen = open({ saved: view(EMPTY_BRIEF) });
    expect(screen.text()).toContain(NOT_ENOUGH);
    expect(screen.text()).not.toContain(NONE_YET);
    expect(screen.find(CREATE)!.props.disabled).toBe(false);
  });

  it("shows when the brief was created, in the app's time zone", () => {
    expect(open({ saved: view() }).text()).toContain("נוצר ב-8 בדצמבר 2026, 09:30");
  });

  it("says when none was created yet", () => {
    expect(open().text()).toContain(NONE_YET);
  });

  it("creates a brief with the therapist's token and shows it", async () => {
    answer(BRIEF);
    const screen = open();
    await create(screen);
    expect(fetchMock.mock.calls.map(([url, init]) => [init.method, url])).toEqual([["POST", AI]]);
    expect(fetchMock.mock.calls[0][1].headers.Authorization).toBe(`Bearer ${therapist}`);
    expect(screen.text()).toContain("SENTENCE-ONE");
    expect(screen.text()).not.toContain(NONE_YET);
    expect(refresh).toHaveBeenCalled(); // a source may be a note the page does not have yet
  });

  it("shows a loading state, keeping the saved brief, and sends one request for a double click", async () => {
    let respond!: (response: Response) => void;
    fetchMock.mockImplementation(() => new Promise<Response>((resolve) => (respond = resolve)));
    const screen = open({ saved: view() });
    const onClick = screen.find(CREATE)!.props.onClick as () => void;
    onClick();
    onClick(); // a second click before the screen renders again
    const button = screen.find(CREATE)!;
    expect(button.props.disabled).toBe(true);
    expect(button.props["aria-busy"]).toBe(true);
    expect(screen.nodes().filter((n) => n.props.role === "status").map(textOf).join("")).toContain("יוצר תקציר");
    expect(screen.text()).toContain("SENTENCE-ONE");
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
    respond(jsonResponse({ ...BRIEF, record_sentences: [{ ...BRIEF.record_sentences[0], text: "NEW-SENTENCE" }] }));
    await done(screen);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(screen.find(CREATE)!.props.disabled).toBe(false);
    expect(screen.text()).toContain("NEW-SENTENCE");
    expect(screen.text()).not.toContain("SENTENCE-TWO");
  });

  // Named: fixed Hebrew errors, never a service body, and no retry.
  it.each([
    [403, "המטופל/ת לא נמצא/ה"],
    [404, CREATE_FAILED],
    [422, CREATE_FAILED],
    [500, CREATE_FAILED],
    [502, CREATE_FAILED],
  ])("shows a fixed message for HTTP %i and keeps the saved brief", async (status, message) => {
    answer({ detail: "RAW-BODY" }, status);
    const screen = open({ saved: view() });
    await create(screen);
    expect(alertText(screen)).toBe(message);
    expect(screen.text()).not.toContain("RAW-BODY");
    expect(screen.text()).toContain("SENTENCE-ONE");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("says a timed-out brief may still arrive", async () => {
    fetchMock.mockRejectedValue(new DOMException("", "TimeoutError"));
    const screen = open();
    await create(screen);
    expect(alertText(screen)).toContain("ייתכן שהתקציר עדיין נוצר");
  });

  it.each([
    ["unreachable", () => fetchMock.mockRejectedValue(new TypeError("connect ECONNREFUSED http://ai.test:8003"))],
    ["not configured", () => vi.stubEnv("AI_URL", undefined)],
    ["a brief with a sentence that has no source", () => answer({ ...BRIEF, record_sentences: [{ text: "RAW-BODY", sources: [] }] })],
  ])("shows the fixed message when ai-service is %s", async (_, arrange) => {
    arrange();
    const screen = open();
    await create(screen);
    expect(alertText(screen)).toBe(CREATE_FAILED);
    expect(screen.text()).not.toContain("ai.test");
    expect(screen.text()).not.toContain("RAW-BODY");
  });
});

describe("the create action", () => {
  it("test_brief_rejects_patient_token", async () => {
    token = patient;
    await expect(createBriefAction("patient-1")).rejects.toMatchObject({ url: "/login" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("does not call the service for a malformed id", async () => {
    expect(await createBriefAction("a/../b")).toEqual({ ok: false, message: "המטופל/ת לא נמצא/ה" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("401 sends the user to /login", async () => {
    answer({}, 401);
    await expect(createBriefAction("patient-1")).rejects.toMatchObject({ url: "/login?error=expired" });
  });

  // Named: AI_URL and the token stay on the server.
  it("returns no token and no service URL, and no browser file reads the settings", async () => {
    answer(BRIEF);
    const result = JSON.stringify(await createBriefAction("patient-1"));
    expect(result).not.toContain("ai.test");
    expect(result).not.toContain(therapist);
    for (const name of ["./BriefSection.tsx", "../../../../lib/brief.ts"]) {
      const source = readFileSync(new URL(name, import.meta.url), "utf8");
      expect(source).not.toMatch(/lib\/config|from "\.\/config"|process\.env|AI_URL|callService|api\/ai/);
    }
  });
});

describe("the saved brief on the patient page", () => {
  const PATIENT = { patient_id: "patient-1", display_name: "נועה דמו", treatment_approaches: [], focus_topics: [], index_event: null };
  const NOTE = {
    note_id: NOTE_ID,
    patient_id: "patient-1",
    type: "written",
    status: "approved",
    text: "תוכן לדוגמה",
    homework: null,
    s3_key: null,
    published: false,
    created_at: "2026-12-01T09:00:00+00:00",
    updated_at: "2026-12-01T09:00:00+00:00",
    appointment_id: null,
    attempt: null,
    failed_stage: null,
    error_code: null,
    files_deleted_at: null,
    edited_at: null,
  };
  // An approved recording summary is a source too: its row is in the recordings card.
  const RECORDING = { ...NOTE, note_id: OTHER_ID, type: "audio", appointment_id: "2026-11-24T08:00:00Z", attempt: 1 };
  const serve = (brief: () => Response) =>
    fetchMock.mockImplementation(async (url: string) =>
      url === SAVED
        ? brief()
        : jsonResponse(url.includes("/slots") ? [] : url.endsWith("/consents") ? {} : url.endsWith("/notes") ? [NOTE, RECORDING] : PATIENT),
    );
  const render = async () => renderToStaticMarkup(await Page({ params: Promise.resolve({ id: "patient-1" }) }));

  it("shows it first, with source links that match a row of the page, and does not call ai-service", async () => {
    serve(() => jsonResponse(BRIEF));
    const html = await render();
    expect(html.indexOf("תקציר לפני פגישה")).toBeLessThan(html.indexOf("פגישות והקלטות"));
    expect(html).toContain("SENTENCE-ONE");
    for (const id of [NOTE_ID, OTHER_ID]) {
      expect(html).toContain(`href="#note-${id}"`);
      expect(html).toMatch(new RegExp(`<li[^>]*id="note-${id}"`));
    }
    expect(fetchMock.mock.calls.some(([url]) => (url as string).startsWith("http://ai.test"))).toBe(false);
    expect(html).not.toContain("ai.test");
    expect(html).not.toContain("records.test");
    expect(html).not.toContain(therapist);
  });

  it("says none was created on a 404", async () => {
    serve(() => jsonResponse({ detail: "No brief saved" }, 404));
    const html = await render();
    expect(html).toContain(NONE_YET);
    expect(html).not.toContain(LOAD_FAILED);
    expect(html).not.toContain("No brief saved");
  });

  it.each([
    ["a 500", () => jsonResponse({ detail: "RAW-BODY" }, 500)],
    ["a malformed brief", () => jsonResponse({ status: "RAW-BODY" })],
  ])("keeps the rest of the page on %s", async (_, brief) => {
    serve(brief);
    const html = await render();
    expect(html).toContain(LOAD_FAILED);
    expect(html).not.toContain(NONE_YET);
    expect(html).toContain("תוכן לדוגמה");
    expect(html).not.toContain("RAW-BODY");
  });

  it("401 on the brief sends the user to /login", async () => {
    serve(() => jsonResponse({}, 401));
    await expect(render()).rejects.toMatchObject({ url: "/login?error=expired" });
  });
});
