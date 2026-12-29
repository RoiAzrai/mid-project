import { readFileSync } from "node:fs";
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
/** The assistant box comes after the greeting (who and when), and the old card with its link is gone. */
const expectAssistantBox = (html: string) => {
  expect(html).toContain('for="ask-assistant"');
  expect(html).toContain("Togepy, העוזר האישי");
  expect(html.indexOf("שלום דנה דמו")).toBeLessThan(html.indexOf("ask-assistant"));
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

// The page can be rendered again for another therapist without a full load: without a key of its own, the box
// would keep the first one's draft and send it as the second one's.
it("test_the_home_page_gives_each_therapist_a_question_box_of_their_own", async () => {
  const { AskAssistant } = await import("./AskAssistant");
  const keyOf = async () => (await pageModule.default()).props.children.find((child: { type?: unknown } | null) => child?.type === AskAssistant).key;
  serve([]);
  expect(await keyOf()).toBe("therapist-demo");
  token = signToken({ role: "therapist", therapistId: "therapist-other", displayName: "אחר" }, TEST_TOKEN_SETTINGS);
  expect(await keyOf()).toBe("therapist-other");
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

  it("makes no request for the assistant: the page only reads today's slots, the coming ones, the past ones and the patients", async () => {
    serve([]);
    await render();
    const calls = fetchMock.mock.calls.map(([url, init]) => `${init?.method ?? "GET"} ${new URL(url).pathname}`);
    // Today's slots, the coming ones (next appointment) and the past ones (meetings without a summary).
    expect(calls.sort()).toEqual(["GET /patients", "GET /slots", "GET /slots", "GET /slots"]);
  });

  describe("the tasks card", () => {
    const CARD_TITLE = "משימות";
    const card = (html: string) => html.match(/<section[^>]*aria-labelledby="tasks-title".*?<\/section>/)?.[0];
    const note = (over: Record<string, unknown> = {}) => ({
      note_id: "20261206T090000000000Z-0123456789abcdef",
      patient_id: "patient-1",
      type: "audio",
      status: "draft",
      text: "T",
      homework: null,
      s3_key: null,
      published: false,
      created_at: "2026-12-06T09:00:00+00:00",
      updated_at: "2026-12-06T09:00:00+00:00",
      appointment_id: null,
      attempt: 1,
      failed_stage: null,
      error_code: null,
      files_deleted_at: null,
      edited_at: null,
      ...over,
    });
    // Notes per patient id; /slots gives `slots`; the brief is 404.
    const serveNotes = (slots: unknown[], notes: Record<string, unknown[]>, notesStatus = 200) =>
      fetchMock.mockImplementation(async (url: string) => {
        const path = new URL(url).pathname;
        if (path.endsWith("/brief")) return jsonResponse({}, 404);
        if (path.endsWith("/notes")) return jsonResponse(notesStatus === 200 ? (notes[path.split("/")[2]] ?? []) : {}, notesStatus);
        return jsonResponse(path === "/slots" ? slots : PATIENTS);
      });
    const past = (day: string, hour: string, patient = "patient-1") => slot(`2026-12-0${day}T${hour}:00:00Z`, { patient_id: patient });

    it("is closed by default, with the number of open tasks in a badge, between the assistant box and the day schedule", async () => {
      serveNotes([past("5", "07"), past("6", "08", "patient-2"), past("6", "05")], {});
      const html = await render();
      const text = card(html)!;
      expect(text).toContain(CARD_TITLE);
      expect(text).toMatch(/aria-expanded="false"/);
      expect(text).toMatch(/aria-controls="tasks-list"/);
      expect(text).toMatch(/<ul id="tasks-list"[^>]*hidden/);
      expect(text).toMatch(/aria-hidden="true">3</);
      expect(html.indexOf("ask-assistant")).toBeLessThan(html.indexOf('id="tasks-title"'));
      expect(html.indexOf('id="tasks-title"')).toBeLessThan(html.indexOf("לוח היום"));
    });

    it("lists every past meeting newest first, each a link to the new-summary page of that meeting", async () => {
      serveNotes([past("5", "07"), past("6", "08", "patient-2"), past("6", "05")], {});
      const text = card(await render())!;
      const hrefs = [...text.matchAll(/href="([^"]+)"/g)].map((m) => m[1]);
      expect(hrefs).toEqual([
        "/therapist/patients/patient-2/new?appointment=2026-12-06T08%3A00%3A00Z",
        "/therapist/patients/patient-1/new?appointment=2026-12-06T05%3A00%3A00Z",
        "/therapist/patients/patient-1/new?appointment=2026-12-05T07%3A00%3A00Z",
      ]);
      expect(text.indexOf("איתי דמו")).toBeLessThan(text.indexOf("נועה דמו")); // 6 December 10:00 comes first
    });

    it("uses the same definition as the assistant: a draft or an approved summary is left out, a failed one is not", async () => {
      const slots = [past("6", "05"), past("6", "06"), past("6", "07")];
      serveNotes(slots, {
        "patient-1": [
          note({ appointment_id: slots[0].slot_id, status: "approved" }),
          note({ note_id: "2", appointment_id: slots[1].slot_id, status: "failed" }),
          note({ note_id: "3", appointment_id: slots[2].slot_id, status: "draft" }),
        ],
      });
      const text = card(await render())!;
      expect(text.match(/href=/g)).toHaveLength(1);
      expect(text).toMatch(/aria-hidden="true">1</);
    });

    it("lists all of them, with no cap and no 'more' line, and not meetings that have not started", async () => {
      const slots = Array.from({ length: 7 }, (_, i) => past("6", String(i).padStart(2, "0")));
      serveNotes([...slots, past("9", "08")], {});
      const text = card(await render())!;
      expect(text.match(/href=/g)).toHaveLength(7);
      expect(text).not.toContain("ועוד");
    });

    it("shows nothing when there is no task, and when the notes cannot be read", async () => {
      serveNotes([], {});
      expect(card(await render())).toBeUndefined();
      serveNotes([past("6", "05")], {}, 500);
      const html = await render();
      expect(card(html)).toBeUndefined();
      expect(html).toContain("שלום דנה דמו"); // the rest of the home is there
    });

    it("test_the_card_never_sends_to_the_assistant", () => {
      const source = readFileSync(new URL("./TasksCard.tsx", import.meta.url), "utf8");
      expect(source).not.toMatch(/putHandoff|sendMessage|fetch|callService|assistant-handoff/);
    });
  });

  describe("the next appointment card", () => {
    const card = (html: string) => html.match(/<section[^>]*aria-labelledby="next-session-name".*?<\/section>/)?.[0];
    const brief = { status: "ok", generated_at: "2026-12-06T07:30:00Z", prompt_version: "brief-v1", record_sentences: [], suggestions: [] };
    const withBrief = (slots: unknown, saved: boolean) =>
      fetchMock.mockImplementation(async (url: string) =>
        url.endsWith("/brief") ? jsonResponse(saved ? brief : {}, saved ? 200 : 404) : jsonResponse(url.includes("/slots") ? slots : PATIENTS),
      );

    it("names the earliest booked patient still to come, with the day and time, between the greeting and the assistant", async () => {
      withBrief(
        [
          slot("2026-12-07T05:00:00Z", { patient_id: "patient-2" }), // already started
          open("2026-12-07T08:00:00Z"),
          slot("2026-12-09T09:00:00Z", { patient_id: "patient-2" }),
          slot("2026-12-08T09:00:00Z"),
        ],
        false,
      );
      const html = await render();
      expect(card(html)).toContain("<bdi>נועה דמו</bdi>");
      expect(card(html)).toMatch(/8 בדצמבר, <bdi dir="ltr">11:00<\/bdi>/);
      expect(card(html)).toMatch(/href="\/therapist\/patients\/patient-1"[^>]*>הכנת תקציר<\/a>/);
      expect(html.indexOf("שלום")).toBeLessThan(html.indexOf("next-session-name"));
      expect(html.indexOf("next-session-name")).toBeLessThan(html.indexOf("ask-assistant"));
      const urls = fetchMock.mock.calls.map(([url]) => decodeURIComponent(url));
      expect(urls).toContain("http://appointments.test:8001/slots?from=2026-12-07T06:00:00Z");
    });

    it("offers to show the brief when one is saved", async () => {
      withBrief([slot("2026-12-08T09:00:00Z")], true);
      expect(card(await render())).toContain(">הצגת התקציר</a>");
    });

    it("is left out when nobody is booked, or the patient is unknown", async () => {
      withBrief([open("2026-12-08T09:00:00Z")], false);
      expect(card(await render())).toBeUndefined();
      withBrief([slot("2026-12-08T09:00:00Z", { patient_id: "gone" })], false);
      expect(card(await render())).toBeUndefined();
    });

    it("is left out when the coming appointments cannot be read, and today is still shown", async () => {
      fetchMock.mockImplementation(async (url: string) => {
        if (url.includes("/patients")) return jsonResponse(PATIENTS);
        return url.includes("to=") ? jsonResponse([]) : jsonResponse({ detail: "RAW-BODY" }, 500);
      });
      const html = await render();
      expect(card(html)).toBeUndefined();
      expect(html).toContain(NONE_PLANNED);
      expect(html).not.toContain("RAW-BODY");
    });
  });

  it("shows a day with appointments: greeting, bounds, one column, the patients in time order, the card", async () => {
    serve([slot("2026-12-07T13:00:00Z", { patient_id: "patient-2" }), slot("2026-12-07T09:00:00Z"), open("2026-12-07T11:00:00Z")]);
    const html = await render();
    expect(html).toContain("שלום דנה דמו");
    expect(html).toMatch(/מתחיל ב-<bdi dir="ltr">11:00<\/bdi>, מסיים ב-<bdi dir="ltr">15:50<\/bdi>/);
    expect(html).toContain("--days:1");
    expect(html).toContain('data-state="open"');
    expect(html.indexOf("מתחיל")).toBeLessThan(html.indexOf("--days:1"));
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

  it("counts an off-grid appointment: in the note and the bounds", async () => {
    serve([slot("2026-12-07T16:30:00Z")]); // 18:30
    const html = await render();
    expect(html).toContain(OFF_GRID);
    expect(html).toMatch(/מסיים ב-<bdi dir="ltr">19:20<\/bdi>/);
    expect(html).not.toContain(NONE_PLANNED);
  });

  // Named: the home has no list of today's patients, only the grid, the bounds and the off-grid note.
  it("has no list of today's patients, even with appointments", async () => {
    serve([slot("2026-12-07T09:00:00Z"), slot("2026-12-07T13:00:00Z", { patient_id: "patient-2" })]);
    const html = await render();
    expect(html).not.toContain(LIST_TITLE);
  });

  it("shows an unknown patient by the fallback name, with no link", async () => {
    serve([slot("2026-12-07T09:00:00Z", { patient_id: "gone" })]);
    const html = await render();
    expect(html).toContain("מטופל/ת לא מזוהה/ת");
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
    expect(html).toContain('<a href="/therapist/schedule">ללוח עבודה שבועי</a>');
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
