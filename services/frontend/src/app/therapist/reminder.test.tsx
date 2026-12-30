// The pre-session reminder card. The real action runs; only fetch, the clock and the browser storage are fake.
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { signToken } from "../../lib/tokens";
import { jsonResponse, Redirect, TEST_ENV, TEST_TOKEN_SETTINGS } from "../../test/env";
import { flushEffects, mount, textOf, unmount } from "../../test/mini-react";

const therapist = signToken({ role: "therapist", therapistId: "therapist-demo", displayName: "דנה דמו" }, TEST_TOKEN_SETTINGS);
let token: string | undefined = therapist;
let refused = false;
const redirect = vi.fn((url: string) => {
  throw new Redirect(url);
});
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  ...(await import("../../test/mini-react")).hooks,
}));
vi.mock("next/link", () => ({ default: (props: React.ComponentProps<"a">) => <a {...props} /> }));
vi.mock("next/headers", () => ({
  cookies: async () => {
    if (refused) throw new Error("unexpected response");
    return { get: () => (token ? { name: "tb_session", value: token } : undefined) };
  },
}));
let pathname = "/therapist";
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn() }),
  usePathname: () => pathname,
  unstable_rethrow: (error: unknown) => {
    if (error instanceof Redirect) throw error;
  },
  redirect,
}));

const { SessionReminder } = await import("./SessionReminder");
const { nextSessionAction } = await import("./reminder-actions");
const { BriefSection } = await import("./patients/[id]/BriefSection");
const { putBriefRequest, timeLeftText } = await import("../../lib/reminder");
const { GET: sessionRoute } = await import("../session/route");
const { ConversationProvider, useConversation } = await import("./assistant/ConversationProvider");

/** 14:00 in Asia/Jerusalem. */
const NOW = Date.parse("2026-12-08T12:00:00Z");
const MINUTE = 60_000;
const inMinutes = (minutes: number) => new Date(NOW + minutes * MINUTE).toISOString();
const slot = (minutes: number, over: object = {}) => ({
  slot_id: `slot-${minutes}`,
  therapist_id: "therapist-demo",
  start_time: inMinutes(minutes),
  end_time: inMinutes(minutes + 50),
  status: "booked",
  published: true,
  patient_id: "patient-1",
  ...over,
});
const brief = (generatedAt: string) => ({
  status: "ok" as const,
  generated_at: generatedAt,
  prompt_version: "brief-v1",
  record_sentences: [],
  suggestions: [],
});

let slots: object[] = [];
let saved: object | null = null;
let slotsStatus = 200;
let briefStatus = 200;
const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
  // The browser's session check: the real route answers it.
  if (url === "/session") return sessionRoute(new Request("http://localhost/session", init));
  if (url.includes("/slots")) return jsonResponse(slots, slotsStatus);
  if (init?.method === "POST") return jsonResponse(brief(inMinutes(0)));
  if (briefStatus !== 200) return jsonResponse({}, briefStatus);
  return saved ? jsonResponse(saved) : jsonResponse({}, 404);
});
const posts = () => fetchMock.mock.calls.filter(([, init]) => init?.method === "POST").length;

function storage() {
  const items = new Map<string, string>();
  return {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => void items.set(key, value),
    removeItem: (key: string) => void items.delete(key),
  };
}

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  for (const [key, value] of Object.entries(TEST_ENV)) vi.stubEnv(key, value);
  vi.stubGlobal("fetch", fetchMock);
  vi.stubGlobal("localStorage", storage());
  fetchMock.mockClear();
  redirect.mockClear();
  token = therapist;
  refused = false;
  briefStatus = 200;
  slots = [];
  saved = null;
  slotsStatus = 200;
  pathname = "/therapist";
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

type Screen = ReturnType<typeof mount>;
const wait = async (minutes = 0) => {
  await vi.advanceTimersByTimeAsync(minutes * MINUTE);
  await vi.dynamicImportSettled();
};
/** A page load: mounts the card and lets the first check finish. */
async function open() {
  // As in the therapist layout: the card reaches the conversation.
  const screen = mount(
    <ConversationProvider owner="therapist-demo" checkTimeoutMs={1000}>
      <SessionReminder />
    </ConversationProvider>,
  );
  screen.nodes();
  flushEffects();
  await wait();
  return screen;
}
const card = (screen: Screen) => screen.nodes().find((n) => n.type === "aside");
const actions = (screen: Screen) =>
  screen.nodes().filter((n) => n.type === "a" || n.type === "button").map((n) => (n.props["aria-label"] as string | undefined) ?? textOf(n));
const prepare = (screen: Screen) => screen.nodes().find((n) => n.type === "a")!;

const PREPARE = "הכנת תקציר";
const SHOW = "הצגת התקציר";
const SNOOZE = "תזכיר לי 10 דקות לפני";
const CLOSE = "סגירה";

describe("when the card shows", () => {
  it("is not shown without a booked appointment", async () => {
    slots = [slot(30, { status: "free", patient_id: null }), slot(20, { status: "cancelled" })];
    expect(card(await open())).toBeUndefined();
  });

  it("is not shown more than 60 minutes before, and appears at 60", async () => {
    slots = [slot(62)];
    const screen = await open();
    expect(card(screen)).toBeUndefined();
    await wait(2);
    expect(textOf(card(screen)!)).toContain("בעוד 60 דקות, בשעה 15:02");
  });

  it("offers a brief, a snooze and a close between 60 and 10 minutes before", async () => {
    slots = [slot(45)];
    const screen = await open();
    expect(textOf(card(screen)!)).toContain("בעוד 45 דקות, בשעה 14:45");
    expect(actions(screen)).toEqual([PREPARE, SNOOZE, CLOSE]);
  });

  it("offers a brief and a close from 10 minutes before", async () => {
    slots = [slot(10)];
    const screen = await open();
    expect(textOf(card(screen)!)).toContain("בעוד 10 דקות, בשעה 14:10");
    expect(actions(screen)).toEqual([PREPARE, CLOSE]);
  });

  it("counts down every minute and goes away when the appointment starts", async () => {
    slots = [slot(2)];
    const screen = await open();
    await wait(1);
    expect(textOf(card(screen)!)).toContain("בעוד דקה");
    slotsStatus = 500; // the start time alone is enough to take it away
    await wait(1);
    expect(card(screen)).toBeUndefined();
  });

  it("skips a started appointment and shows the next one while a session is running", async () => {
    slots = [slot(-20), slot(40)];
    expect(textOf(card(await open())!)).toContain("בשעה 14:40");
  });

  it("is announced politely and takes no focus", async () => {
    slots = [slot(45)];
    const screen = await open();
    expect(screen.nodes().some((n) => n.props.role === "status" && textOf(n).includes("14:45"))).toBe(true);
    expect(card(screen)!.props["aria-label"]).toBe("תזכורת לפני פגישה");
    expect(screen.nodes().some((n) => n.props.autoFocus || n.props.role === "dialog")).toBe(false);
  });
});

// A reply that was on its way while the login changed: it was read for the therapist before.
describe("a reply that arrives late", () => {
  const other = () => signToken({ role: "therapist", therapistId: "therapist-other", displayName: "אחר" }, TEST_TOKEN_SETTINGS, NOW);

  /** A page load whose appointment answer is still on its way. */
  async function openPending() {
    slots = [slot(45)];
    let respond!: () => void;
    fetchMock.mockImplementationOnce(() => new Promise<Response>((resolve) => (respond = () => resolve(jsonResponse(slots)))));
    const screen = await open();
    return { screen, respond };
  }

  it.each([
    ["another therapist logged in", () => (token = other())],
    ["the session ended", () => (token = undefined)],
  ])("test_a_late_reminder_is_never_shown_after_%s", async (_, change) => {
    const { screen, respond } = await openPending();
    change();
    respond();
    await wait();
    expect(card(screen)).toBeUndefined();
    expect(screen.text()).toBe("");
  });

  it("test_a_late_reminder_is_not_shown_without_a_clear_answer_about_the_session", async () => {
    const { screen, respond } = await openPending();
    const routed = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (url, init) => (url === "/session" ? new Response(null, { status: 500 }) : routed(url, init)));
    respond();
    await wait();
    expect(screen.text()).toBe("");
    fetchMock.mockImplementation(routed);
    await wait(1); // the next minute asks again
    expect(card(screen)).toBeDefined();
  });
});

describe("on the chat screen's one slim line", () => {
  it("gives the line and each button a short text, and keeps the full one", async () => {
    slots = [slot(45)];
    const screen = await open();
    const short = screen.nodes().filter((n) => n.props["data-short"]).map((n) => n.props["data-short"]);
    expect(short).toEqual(["פגישה בעוד 45 דק׳ · 14:45", "תקציר", "תזכיר לי"]);
    expect(actions(screen)).toEqual([PREPARE, SNOOZE, CLOSE]);
  });

  it("lets the line wrap on a narrow screen, so the time is never cut off", () => {
    const css = readFileSync(new URL("./reminder.module.css", import.meta.url), "utf8");
    const narrow = css.slice(css.indexOf("@media (max-width: 52rem)"), css.indexOf("@container"));
    expect(narrow).toMatch(/\.card p \{[^}]*white-space: normal;/);
    expect(narrow).not.toContain("ellipsis");
  });

  it("leaves room between the buttons and the border without a taller line or a smaller target", () => {
    const css = readFileSync(new URL("./reminder.module.css", import.meta.url), "utf8");
    const rule = /body:has\(\[data-chat-screen\], \[data-reminder-top\]\) \.card > div > \* \{([^}]*)\}/.exec(css)![1];
    expect(rule).toContain("border-block: var(--s1) solid transparent;");
    expect(rule).toContain("background-clip: padding-box;");
    expect(rule).not.toContain("block-size:");
  });

  it("uses the short texts on a narrow chat screen only, and hides them from a screen reader", () => {
    const css = readFileSync(new URL("./reminder.module.css", import.meta.url), "utf8");
    expect(css).toMatch(/@media \(max-width: 52rem\) \{\s*body:has\(\[data-chat-screen\], \[data-reminder-top\]\) \.card \[data-short\]/);
    expect(css).toContain('content: attr(data-short) / "";');
  });
});

describe("the close button", () => {
  it("is an X icon with the name סגירה and a 44px target", async () => {
    slots = [slot(45)];
    const screen = await open();
    const close = screen.find(CLOSE)!;
    expect(close.props["aria-label"]).toBe(CLOSE);
    expect(textOf(close)).toBe("");
    expect(screen.nodes().some((n) => n.type === "svg" && n.props["aria-hidden"] === "true")).toBe(true);
    const css = readFileSync(new URL("./reminder.module.css", import.meta.url), "utf8");
    expect(css).toMatch(/\.close \{[^}]*inline-size: var\(--tap\);[^}]*block-size: var\(--tap\);/);
  });
});

describe("with a longer REMINDER_MINUTES", () => {
  const WEEK = 7 * 24 * 60;
  /** Two days and three hours ahead: Thursday 17:00. */
  const FAR = 2 * 24 * 60 + 3 * 60;
  beforeEach(() => vi.stubEnv("REMINDER_MINUTES", String(WEEK)));

  it("asks for appointments that far ahead", async () => {
    await nextSessionAction();
    const query = new URL(fetchMock.mock.calls[0][0]).searchParams;
    expect(query.get("to")).toBe("2026-12-15T12:00:00Z");
  });

  it("shows the weekday, date, hour and time left of an appointment days ahead", async () => {
    slots = [slot(FAR)];
    const screen = await open();
    expect(textOf(card(screen)!)).toContain("הפגישה הבאה ביום חמישי, 10 בדצמבר, בשעה 17:00, בעוד יומיים ו-3 שעות.");
    expect(actions(screen)).toEqual([PREPARE, SNOOZE, CLOSE]);
    expect(screen.nodes().some((n) => n.props.role === "status" && textOf(n).includes("ביום חמישי, 10 בדצמבר, בשעה 17:00"))).toBe(true);
  });

  it("shows hours and minutes on the same day", async () => {
    slots = [slot(135)];
    expect(textOf(card(await open())!)).toContain("הפגישה הבאה ביום שלישי, 8 בדצמבר, בשעה 16:15, בעוד שעתיים ו-15 דקות.");
  });

  it("changes to the short text 60 minutes before", async () => {
    slots = [slot(61)];
    const screen = await open();
    expect(textOf(card(screen)!)).toContain("בעוד שעה ודקה.");
    await wait(1);
    expect(textOf(card(screen)!)).toContain("הפגישה הבאה מתחילה בעוד 60 דקות, בשעה 15:01.");
    expect(textOf(card(screen)!)).not.toContain("בדצמבר");
  });

  it("is not shown before the window, and appears when it opens", async () => {
    slots = [slot(WEEK + 2)];
    const screen = await open();
    expect(card(screen)).toBeUndefined();
    await wait(2);
    expect(card(screen)).toBeDefined();
  });

  /** A later visit, with a login of that time. */
  const openAt = (minutes: number) => {
    vi.setSystemTime(NOW + minutes * MINUTE);
    token = signToken({ role: "therapist", therapistId: "therapist-demo", displayName: "דנה דמו" }, TEST_TOKEN_SETTINGS, Date.now());
    return open();
  };

  it("keeps a close for a far appointment until it starts, also after another choice", async () => {
    slots = [slot(FAR)];
    (await open()).click(CLOSE);
    slots = [slot(30)]; // a nearer one is booked, and closing it rewrites the saved choices
    (await open()).click(CLOSE);
    slots = [slot(FAR)];
    expect(card(await openAt(24 * 60))).toBeUndefined();
    expect(card(await openAt(FAR - 5))).toBeUndefined();
    // The appointment is still there to show: only the saved choice hides it.
    expect(await nextSessionAction()).toMatchObject({ session: { slotId: `slot-${FAR}` } });
  });

  it("keeps a snooze for a far appointment until 10 minutes before it", async () => {
    slots = [slot(FAR)];
    (await open()).click(SNOOZE);
    expect(card(await openAt(FAR - 11))).toBeUndefined();
    expect(actions(await openAt(FAR - 10))).toEqual([PREPARE, CLOSE]);
  });

  it.each([
    [61, "שעה ודקה"],
    [62, "שעה ושתי דקות"],
    [120, "שעתיים"],
    [185, "3 שעות ו-5 דקות"],
    [1439, "23 שעות ו-59 דקות"],
    [1440, "יום"],
    [1500, "יום ושעה"],
    [1559, "יום ושעה"],
    [2880, "יומיים"],
    [3000, "יומיים ושעתיים"],
    [WEEK, "7 ימים"],
    [WEEK - 60, "6 ימים ו-23 שעות"],
  ])("says %i minutes as %s", (minutes, text) => {
    expect(timeLeftText(minutes)).toBe(text);
  });
});

describe("the choice is remembered for the appointment", () => {
  it("snooze hides the card until 10 minutes before, also after a reload", async () => {
    slots = [slot(45)];
    const screen = await open();
    screen.click(SNOOZE);
    expect(card(screen)).toBeUndefined();
    const reloaded = await open();
    expect(card(reloaded)).toBeUndefined();
    await wait(35);
    expect(actions(reloaded)).toEqual([PREPARE, CLOSE]);
  });

  it.each([45, 8])("close at %i minutes before keeps it closed, also after a reload", async (minutes) => {
    slots = [slot(minutes)];
    const screen = await open();
    screen.click(CLOSE);
    expect(card(screen)).toBeUndefined();
    const reloaded = await open();
    await wait(minutes - 5);
    expect(card(reloaded)).toBeUndefined();
  });

  it("does not hide another appointment", async () => {
    slots = [slot(45)];
    (await open()).click(CLOSE);
    slots = [slot(50)];
    expect(card(await open())).toBeDefined();
  });

  it("still closes when the browser refuses storage", async () => {
    vi.stubGlobal("localStorage", undefined);
    slots = [slot(45)];
    const screen = await open();
    screen.click(CLOSE);
    expect(card(screen)).toBeUndefined();
  });
});

describe("the brief button", () => {
  it("opens the patient page in a new tab", async () => {
    slots = [slot(45)];
    const link = prepare(await open());
    expect(link.props).toMatchObject({ href: "/therapist/patients/patient-1", target: "_blank", rel: "noopener" });
  });

  it.each([
    ["no brief", null, PREPARE],
    ["a brief from yesterday", brief("2026-12-07T12:00:00Z"), PREPARE],
    ["a brief from today", brief("2026-12-08T05:00:00Z"), SHOW],
  ])("with %s reads %s", async (_, existing, label) => {
    saved = existing;
    slots = [slot(45)];
    expect(textOf(prepare(await open()))).toBe(label);
  });

  const section = async () => {
    const screen = mount(<BriefSection patientId="patient-1" saved={null} loadFailed={false} noteIds={[]} />);
    screen.nodes();
    flushEffects();
    await wait();
    return screen;
  };

  it("creates the brief once: a reload does not create it again", async () => {
    slots = [slot(45)];
    (prepare(await open()).props.onClick as () => void)();
    await section();
    expect(posts()).toBe(1);
    await section();
    expect(posts()).toBe(1);
  });

  it("only shows a brief that was created today", async () => {
    saved = brief("2026-12-08T05:00:00Z");
    slots = [slot(45)];
    (prepare(await open()).props.onClick as () => void)();
    const view = briefView(brief("2026-12-08T05:00:00Z"), "Asia/Jerusalem");
    const screen = mount(<BriefSection patientId="patient-1" saved={view} loadFailed={false} noteIds={[]} />);
    screen.nodes();
    flushEffects();
    await wait();
    expect(screen.find("סגור")).toBeDefined();
    expect(posts()).toBe(0);
  });

  it.each([
    ["for another patient", () => putBriefRequest("patient-2", "create")],
    [
      "that is old",
      () => {
        putBriefRequest("patient-1", "create");
        vi.setSystemTime(NOW + 5 * MINUTE);
      },
    ],
  ])("ignores a request %s", async (_, put) => {
    put();
    await section();
    expect(posts()).toBe(0);
  });
});

describe("the brief button on the chat screen", () => {
  let conversation: ReturnType<typeof useConversation>;
  function Probe() {
    conversation = useConversation();
    return null;
  }
  const PATIENT = { patient_id: "patient-1", display_name: "נועה דמו", treatment_approaches: [], focus_topics: [], index_event: null };
  let nameStatus = 200;
  beforeEach(() => {
    pathname = "/therapist/assistant";
    nameStatus = 200;
    slots = [slot(45)];
    const base = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (url, init) => {
      if (url === "/session") return sessionRoute(new Request("http://localhost/session", init));
      return url.endsWith("/patients/patient-1") ? jsonResponse(PATIENT, nameStatus) : base(url, init);
    });
    return () => void fetchMock.mockImplementation(base);
  });

  async function openInChat() {
    const screen = mount(
      <ConversationProvider owner="therapist-demo" checkTimeoutMs={1000}>
        <Probe />
        <SessionReminder />
      </ConversationProvider>,
    );
    screen.nodes();
    flushEffects();
    await wait();
    return screen;
  }
  const turns = () => conversation.getState().turns;

  it.each([
    ["on the chat screen", "/therapist/assistant", 1],
    ["on another screen, which may hold typed text", "/therapist/patients", 0],
  ])("when the session is gone, the check clears, and leaves only the chat: %s", async (_, at, left) => {
    pathname = at;
    const replace = vi.fn();
    vi.stubGlobal("window", { location: { replace, pathname: at } });
    await openInChat();
    conversation.setDraft("טיוטה");
    token = undefined;
    refused = false;
    await wait(1);
    expect(replace).toHaveBeenCalledTimes(left);
    expect(conversation.getState().draft).toBe("");
  });

  it.each([
    ["on the chat screen", "/therapist/assistant", 1],
    ["on another screen, which may hold typed text", "/therapist/patients", 0],
  ])("test_the_check_finds_another_therapist_and_clears_at_once: %s", async (_, at, left) => {
    pathname = at;
    const replace = vi.fn();
    vi.stubGlobal("window", { location: { replace, pathname: at } });
    const screen = await openInChat();
    expect(card(screen)).toBeDefined();
    conversation.setDraft("טיוטה של א");
    token = signToken({ role: "therapist", therapistId: "therapist-other", displayName: "אחר" }, TEST_TOKEN_SETTINGS, NOW);
    fetchMock.mockClear();
    await wait(1);
    expect(conversation.getState().draft).toBe("");
    expect(card(screen)).toBeUndefined();
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual(["/session"]); // nothing is read for the one who does not match
    expect(replace.mock.calls).toEqual(left ? [["/therapist/assistant"]] : []);
  });

  it("test_on_another_screen_the_button_is_off_while_the_chat_writes_that_patients_brief", async () => {
    const screen = await openInChat();
    let respond!: (response: Response) => void;
    fetchMock.mockImplementationOnce(() => new Promise<Response>((resolve) => (respond = resolve)));
    screen.click(PREPARE);
    pathname = "/therapist";
    expect(screen.find(PREPARE)!.props.disabled).toBe(true);
    expect(screen.nodes().some((n) => n.type === "a")).toBe(false);
    slots = [slot(50, { patient_id: "patient-2" })];
    await wait(1);
    expect(prepare(screen).props.href).toBe("/therapist/patients/patient-2"); // another patient's is not held back
    respond(jsonResponse({}, 500));
    slots = [slot(45)];
    await wait(1);
    expect(prepare(screen).props.href).toBe("/therapist/patients/patient-1"); // it failed: free again
  });

  describe("when the tab is returned to", () => {
    let replace: ReturnType<typeof vi.fn>;
    let win: EventTarget;
    let doc: EventTarget & { visibilityState: string };
    beforeEach(() => {
      replace = vi.fn();
      win = Object.assign(new EventTarget(), { location: { replace, pathname: "/therapist/assistant" } });
      doc = Object.assign(new EventTarget(), { visibilityState: "visible" });
      vi.stubGlobal("window", win);
      vi.stubGlobal("document", doc);
    });
    const checks = () => fetchMock.mock.calls.filter(([url]) => url.includes("/slots")).length;
    const EVENTS = [
      ["visibilitychange", () => doc.dispatchEvent(new Event("visibilitychange"))],
      ["focus", () => win.dispatchEvent(new Event("focus"))],
    ] as const;

    it.each(EVENTS)("test_another_therapist_is_found_at_once_on_%s", async (_, fire) => {
      await openInChat();
      conversation.setDraft("טיוטה של א");
      token = signToken({ role: "therapist", therapistId: "therapist-other", displayName: "אחר" }, TEST_TOKEN_SETTINGS, NOW);
      fire();
      await wait();
      expect(conversation.getState().draft).toBe("");
      expect(replace.mock.calls).toEqual([["/therapist/assistant"]]);
    });

    const sessions = () => fetchMock.mock.calls.filter(([url]) => url === "/session");

    it("test_the_check_does_not_wait_behind_a_pending_answer_and_that_answer_never_appears", async () => {
      await openInChat();
      let respond!: (response: Response) => void;
      fetchMock.mockClear(); // the load's own session check
      fetchMock.mockImplementationOnce(() => new Promise<Response>((resolve) => (respond = resolve)));
      conversation.send("שאלה של א", 12);
      token = signToken({ role: "therapist", therapistId: "therapist-other", displayName: "אחר" }, TEST_TOKEN_SETTINGS, NOW);
      EVENTS[1][1]();
      await wait();
      expect(turns()).toEqual([]);
      expect(replace.mock.calls).toEqual([["/therapist/assistant"]]);
      const [url, init] = sessions()[0];
      expect(url).toBe("/session"); // the owner is in a header, never in the URL
      expect(init!.headers).toEqual({ "x-conversation-owner": "therapist-demo" });
      respond(jsonResponse({ reply: "תשובה של א", patient_id: null, brief: null, handbook_sources: [] }));
      await wait();
      expect(turns()).toEqual([]);
    });

    it("test_the_check_runs_while_the_card_is_still_waiting_for_its_own_action", async () => {
      await openInChat();
      const routed = fetchMock.getMockImplementation()!;
      fetchMock.mockImplementation((url, init) => (url.includes("/slots") ? new Promise<Response>(() => {}) : routed(url, init)));
      await wait(1); // this minute's action never comes back
      conversation.setDraft("טיוטה של א");
      token = signToken({ role: "therapist", therapistId: "therapist-other", displayName: "אחר" }, TEST_TOKEN_SETTINGS, NOW);
      EVENTS[1][1]();
      await wait();
      expect(conversation.getState().draft).toBe("");
      fetchMock.mockImplementation(routed);
    });

    it.each([
      ["a 500", async () => new Response(null, { status: 500 })],
      ["a failure", async () => Promise.reject(new Error("timeout"))],
    ])("keeps the conversation after %s from the check", async (_, answer) => {
      await openInChat();
      conversation.setDraft("טיוטה");
      fetchMock.mockClear();
      fetchMock.mockImplementationOnce(answer);
      EVENTS[1][1]();
      await wait();
      expect(sessions()).toHaveLength(2); // the check, and the one after the card's own reply
      expect(conversation.getState().draft).toBe("טיוטה");
      expect(replace).not.toHaveBeenCalled();
    });

    it("asks once for both events together, not while one is waiting, and keeps one check a minute", async () => {
      await openInChat();
      fetchMock.mockClear();
      for (const [, fire] of EVENTS) fire();
      await wait();
      expect(checks()).toBe(1);
      await wait(1);
      expect(checks()).toBe(2);
    });

    it("asks nothing while the tab is hidden, or after the card is gone", async () => {
      await openInChat();
      fetchMock.mockClear();
      doc.visibilityState = "hidden";
      for (const [, fire] of EVENTS) fire();
      await wait();
      expect(checks()).toBe(0);
      doc.visibilityState = "visible";
      unmount();
      for (const [, fire] of EVENTS) fire();
      await wait();
      expect(checks()).toBe(0);
    });
  });

  it("is a button, not a link to a new tab", async () => {
    const screen = await openInChat();
    expect(screen.find(PREPARE)).toBeDefined();
    expect(screen.nodes().some((n) => n.type === "a")).toBe(false);
  });

  it("puts the brief in the chat as a message that says whose it is, without opening the patient page", async () => {
    const screen = await openInChat();
    screen.click(PREPARE);
    await wait();
    expect(posts()).toBe(1);
    expect(turns()).toMatchObject([{ role: "assistant", content: "התקציר לפני הפגישה עם נועה דמו:", answer: { patientId: "patient-1" } }]);
    expect(turns()[0].answer!.brief).not.toBeNull();
    expect(localStorage.getItem("tb_brief_request")).toBeNull();
  });

  it("still shows the brief when the name cannot be read", async () => {
    nameStatus = 500;
    const screen = await openInChat();
    screen.click(PREPARE);
    await wait();
    expect(turns()).toMatchObject([{ content: "התקציר לפני הפגישה הבאה:", answer: { patientId: "patient-1" } }]);
  });

  it("is disabled while a brief is being written, so two clicks make one request", async () => {
    const screen = await openInChat();
    screen.click(PREPARE);
    expect(screen.find(PREPARE)!.props.disabled).toBe(true);
    await wait();
    expect(posts()).toBe(1);
  });

  it("is disabled while a message is waiting for its answer", async () => {
    const screen = await openInChat();
    fetchMock.mockImplementationOnce(() => new Promise<Response>(() => {}));
    conversation.send("שאלה", 12);
    expect(screen.find(PREPARE)!.props.disabled).toBe(true);
  });

  const DONE = "התקציר בצ'אט";

  it("cannot be pressed again once the brief is in the chat, before the next check", async () => {
    const screen = await openInChat();
    screen.click(PREPARE);
    await wait();
    expect(screen.find(PREPARE)).toBeUndefined();
    expect(screen.find(DONE)!.props.disabled).toBe(true);
    expect(() => screen.click(DONE)).toThrow("disabled");
    expect(posts()).toBe(1);
  });

  it("stays so after the next check and on another screen", async () => {
    const screen = await openInChat();
    screen.click(PREPARE);
    await wait();
    saved = brief(inMinutes(0)); // what the next check reads
    await wait(1);
    pathname = "/therapist/patients";
    expect(screen.find(DONE)!.props.disabled).toBe(true);
    expect(screen.nodes().some((n) => n.type === "a")).toBe(false);
    pathname = "/therapist/assistant";
    conversation.reset(); // "שיחה חדשה"
    expect(screen.find(DONE)!.props.disabled).toBe(true);
    expect(posts()).toBe(1);
  });

  it("can be pressed again when the request fails", async () => {
    const screen = await openInChat();
    fetchMock.mockImplementationOnce(async () => jsonResponse({}, 500));
    screen.click(PREPARE);
    await wait();
    expect(screen.find(DONE)).toBeUndefined();
    expect(screen.find(PREPARE)!.props.disabled).toBe(false);
    screen.click(PREPARE);
    await wait();
    expect(screen.find(DONE)).toBeDefined();
  });

  it("does not hold back the button of another appointment", async () => {
    const screen = await openInChat();
    screen.click(PREPARE);
    await wait();
    slots = [slot(50)];
    await wait(1);
    expect(screen.find(DONE)).toBeUndefined();
    expect(screen.find(PREPARE)!.props.disabled).toBe(false);
  });

  it("leaves a brief that exists from today as it was: the patient page shows it, and none is written", async () => {
    saved = brief("2026-12-08T05:00:00Z");
    const screen = await openInChat();
    expect(prepare(screen).props).toMatchObject({ target: "_blank" });
    expect(textOf(prepare(screen))).toBe(SHOW);
    expect(posts()).toBe(0);
  });
});

describe("the check", () => {
  it("never reads or sends the patient name", async () => {
    slots = [slot(45)];
    const result = await nextSessionAction();
    expect(result).toEqual({
      ok: true,
      session: {
        slotId: "slot-45",
        patientId: "patient-1",
        startsAt: NOW + 45 * MINUTE,
        date: "יום שלישי, 8 בדצמבר",
        time: "14:45",
        briefToday: false,
        windowMinutes: 60,
      },
    });
    const urls = fetchMock.mock.calls.map(([url]) => new URL(url).pathname);
    expect(urls).toEqual(["/slots", "/patients/patient-1/brief"]);
  });

  it("takes the earliest appointment and asks only for the next hour", async () => {
    slots = [slot(50), slot(25)];
    expect(await nextSessionAction()).toMatchObject({ session: { slotId: "slot-25" } });
    const query = new URL(fetchMock.mock.calls[0][0]).searchParams;
    expect([query.get("from"), query.get("to")]).toEqual(["2026-12-08T12:00:00Z", "2026-12-08T13:00:00Z"]);
  });

  it("calls no model", async () => {
    slots = [slot(45)];
    await open();
    expect(fetchMock.mock.calls.some(([url]) => url.startsWith(TEST_ENV.AI_URL))).toBe(false);
  });

  it("stays silent when it fails, and tries again a minute later", async () => {
    slots = [slot(45)];
    slotsStatus = 500;
    const screen = await open();
    expect(screen.text()).toBe("");
    slotsStatus = 200;
    await wait(1);
    expect(card(screen)).toBeDefined();
  });

  const expired = () => signToken({ role: "therapist", therapistId: "therapist-demo" }, TEST_TOKEN_SETTINGS, NOW - 120 * MINUTE);

  it.each([
    ["the session cookie is gone", () => (token = undefined)],
    ["the token is expired", () => (token = expired())],
    ["appointments answers 401", () => (slotsStatus = 401)],
    ["records answers 401", () => (briefStatus = 401)],
  ])("never redirects: when %s the card goes away silently", async (_, end) => {
    slots = [slot(45)];
    const screen = await open();
    expect(card(screen)).toBeDefined();
    end();
    await wait(1);
    expect(screen.text()).toBe("");
    expect(await nextSessionAction()).toEqual({ ok: true, session: null });
    expect(redirect).not.toHaveBeenCalled();
  });

  // In the app the proxy turns away a request with no session before the action runs, so the call fails.
  it("hides the card when the request itself is refused, and tries again", async () => {
    slots = [slot(45)];
    const screen = await open();
    refused = true;
    await wait(1);
    expect(screen.text()).toBe("");
    expect(redirect).not.toHaveBeenCalled();
    refused = false;
    await wait(1);
    expect(card(screen)).toBeDefined();
  });

  it("leaves the redirect to the user's own next action", async () => {
    token = expired();
    await open();
    const { createBriefAction } = await import("./patients/[id]/brief-actions");
    await expect(createBriefAction("patient-1")).rejects.toEqual(new Redirect("/login"));
  });
});

describe("where it is", () => {
  it("is on every therapist screen", () => {
    expect(readFileSync(new URL("./layout.tsx", import.meta.url), "utf8")).toContain("<SessionReminder />");
  });

  it("sits at the top of the home screen, as on the chat screen", () => {
    const read = (name: string) => readFileSync(new URL(name, import.meta.url), "utf8");
    expect(read("./page.tsx")).toContain("data-reminder-top");
    expect(read("./reminder.module.css")).toMatch(/body:has\(\[data-chat-screen\], \[data-reminder-top\]\) \.corner \{\s*position: static;/);
    // Before the screen's content, so it is first on a screen that is not a flex column.
    const layout = read("./layout.tsx");
    expect(layout.indexOf("<SessionReminder />")).toBeLessThan(layout.indexOf("{children}\n"));
  });

  it("uses logical CSS properties only", () => {
    const css = readFileSync(new URL("./reminder.module.css", import.meta.url), "utf8");
    expect(css).toContain("position: fixed");
    expect(css).not.toMatch(/\b(left|right)\b/);
  });
});

const { briefView } = await import("../../lib/brief");
