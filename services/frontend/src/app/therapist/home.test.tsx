import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { signToken } from "../../lib/tokens";
import { jsonResponse, Redirect, TEST_ENV, TEST_TOKEN_SETTINGS } from "../../test/env";

// Signed at the faked "now": a token signed once would have expired by Friday.
let token = "";
const setNow = (iso: string) => {
  vi.setSystemTime(new Date(iso));
  token = signToken({ role: "therapist", therapistId: "therapist-demo", displayName: "דנה דמו" }, TEST_TOKEN_SETTINGS);
};
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => ({ name: "tb_session", value: token }) }) }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
  redirect: (url: string) => {
    throw new Redirect(url);
  },
}));

const pageModule = await import("./page");
const render = async () => renderToStaticMarkup(await pageModule.default());

const NONE_PLANNED = "אין פגישות מתוכננות היום";
const NONE_TODAY = "אין פגישות היום";
const ERROR_TEXT = "לא הצלחנו לטעון את פגישות היום. נסו שוב בעוד רגע.";
const OFF_GRID = "פגישות מחוץ לשעות הטבלה";
const LIST_TITLE = "המטופלים של היום";

const slot = (start: string, over: Record<string, unknown> = {}) => ({
  slot_id: start,
  start_time: start,
  end_time: new Date(Date.parse(start) + 50 * 60_000).toISOString(),
  status: "booked",
  published: true,
  patient_id: "patient-1",
  ...over,
});
const open = (start: string) => slot(start, { status: "free", patient_id: null });
const patient = (patient_id: string, display_name: string) => ({
  patient_id,
  display_name,
  treatment_approaches: [],
  focus_topics: [],
  index_event: "SECRET-EVENT",
});
const PATIENTS = [patient("patient-1", "נועה דמו"), patient("patient-2", "איתי דמו")];

let fetchMock: ReturnType<typeof vi.fn>;
const serve = (slots: unknown) =>
  fetchMock.mockImplementation(async (url: string) => jsonResponse(url.includes("/slots") ? slots : PATIENTS));
/** The assistant box is the first thing on the page, and the old card with its link is gone. */
const expectAssistantBox = (html: string) => {
  expect(html).toContain('for="ask-assistant"');
  expect(html).toContain("שאל את העוזר האישי");
  expect(html.indexOf("ask-assistant")).toBeLessThan(html.indexOf("שלום דנה דמו"));
  expect(html.match(/href="\/therapist\/assistant"/g)).toBeNull();
  expect(html).not.toContain("assistant-title");
  expect(html).not.toContain("לשיחה עם העוזר");
};

beforeEach(() => {
  for (const [key, value] of Object.entries(TEST_ENV)) vi.stubEnv(key, value);
  vi.useFakeTimers({ toFake: ["Date"] });
  setNow("2026-12-07T06:00:00Z"); // Monday 08:00 in Israel
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("the therapist home", () => {
  it("asks for today's slots only, in Jerusalem time", async () => {
    serve([]);
    await render();
    const urls = fetchMock.mock.calls.map(([url]) => decodeURIComponent(url));
    expect(urls).toContain(
      "http://appointments.test:8001/slots?from=2026-12-07T00:00:00+02:00&to=2026-12-08T00:00:00+02:00",
    );
    expect(pageModule.dynamic).toBe("force-dynamic");
  });

  it("makes no request for the assistant: the page only reads today's slots and the patients", async () => {
    serve([]);
    await render();
    const calls = fetchMock.mock.calls.map(([url, init]) => `${init?.method ?? "GET"} ${new URL(url).pathname}`);
    expect(calls.sort()).toEqual(["GET /patients", "GET /slots"]);
  });

  it("shows a day with appointments: greeting, bounds, one column, the patients in time order, the card", async () => {
    serve([slot("2026-12-07T13:00:00Z", { patient_id: "patient-2" }), slot("2026-12-07T09:00:00Z"), open("2026-12-07T11:00:00Z")]);
    const html = await render();
    expect(html).toContain("שלום דנה דמו");
    expect(html).toMatch(/מתחיל ב-<bdi dir="ltr">11:00<\/bdi>, מסיים ב-<bdi dir="ltr">15:50<\/bdi>/);
    expect(html).toContain("--days:1");
    expect(html).toContain('data-state="open"');
    const list = html.slice(html.indexOf(LIST_TITLE));
    expect(list.indexOf("נועה דמו")).toBeLessThan(list.indexOf("איתי דמו"));
    expect(list).toContain('href="/therapist/patients/patient-1"');
    expect(list).toContain('href="/therapist/patients/patient-2"');
    expect(html.indexOf("מתחיל")).toBeLessThan(html.indexOf("--days:1"));
    expect(html.indexOf("--days:1")).toBeLessThan(html.indexOf(LIST_TITLE));
    expect(html).not.toContain(NONE_PLANNED);
    expect(html).not.toContain("SECRET-EVENT");
    expect(html).not.toContain(OFF_GRID);
    expectAssistantBox(html);
  });

  it("shows an empty working day: the whole grid with its open slots and the line instead of bounds", async () => {
    serve([open("2026-12-07T11:00:00Z")]);
    const html = await render();
    expect(html).toContain(NONE_PLANNED);
    expect(html).not.toContain("מתחיל");
    expect(html).toContain("--days:1");
    expect(html).toMatch(/>08:00<\/bdi>/);
    expect(html).toMatch(/>17:00<\/bdi>/);
    expect(html).toContain('data-state="open"');
    expect(html).not.toContain(LIST_TITLE);
    expectAssistantBox(html);
  });

  it("counts an off-grid appointment: in the note, the bounds and the list", async () => {
    serve([slot("2026-12-07T16:30:00Z")]); // 18:30
    const html = await render();
    expect(html).toContain(OFF_GRID);
    expect(html).toMatch(/מסיים ב-<bdi dir="ltr">19:20<\/bdi>/);
    expect(html).toContain(LIST_TITLE);
    expect(html).not.toContain(NONE_PLANNED);
  });

  it("lists an unknown patient by the fallback name, with no link", async () => {
    serve([slot("2026-12-07T09:00:00Z", { patient_id: "gone" })]);
    const html = await render();
    expect(html).toContain("<bdi>מטופל/ת לא מזוהה/ת</bdi>");
    expect(html).not.toContain("/therapist/patients/");
  });

  it.each([
    ["Friday", "2026-12-11T06:00:00Z"],
    ["Saturday", "2026-12-12T06:00:00Z"],
  ])("%s: no grid, a message, a link to the week and the card", async (_, now) => {
    setNow(now);
    serve([]);
    const html = await render();
    expect(html).toContain(NONE_TODAY);
    expect(html).toContain('<a href="/therapist/schedule">לסיכום השבוע</a>');
    expect(html).not.toContain("--days");
    expect(html).not.toContain(NONE_PLANNED);
    expectAssistantBox(html);
  });

  it("does not say there are no appointments on a Friday that has one", async () => {
    setNow("2026-12-11T06:00:00Z");
    serve([slot("2026-12-11T09:00:00Z")]);
    const html = await render();
    expect(html).not.toContain(NONE_TODAY);
    expect(html).toContain(OFF_GRID);
    expect(html).not.toContain("--days");
  });

  it("401 sends the user to /login", async () => {
    fetchMock.mockImplementation(async () => jsonResponse({}, 401));
    await expect(render()).rejects.toMatchObject({ url: "/login?error=expired" });
  });

  it.each([403, 422, 500])("%i: a fixed Hebrew alert, never the service's body, and the card stays", async (status) => {
    fetchMock.mockImplementation(async () => jsonResponse({ detail: "RAW-BODY" }, status));
    const html = await render();
    expect(html).toContain(ERROR_TEXT);
    expect(html).toContain('role="alert"');
    expect(html).not.toContain("RAW-BODY");
    expect(html).not.toContain(NONE_PLANNED);
    expect(html).not.toContain("--days");
    expectAssistantBox(html);
  });

  // Named: patient names are never logged.
  it("logs nothing while showing or failing", async () => {
    const spies = (["log", "info", "warn", "error", "debug"] as const).map((name) => vi.spyOn(console, name));
    serve([slot("2026-12-07T09:00:00Z")]);
    await render();
    serve([{ detail: "נועה דמו" }]);
    await render();
    for (const spy of spies) expect(spy).not.toHaveBeenCalled();
  });
});
