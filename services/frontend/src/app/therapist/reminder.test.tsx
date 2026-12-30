// The pre-session reminder card. The real action runs; only fetch, the clock and the browser storage are fake.
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { signToken } from "../../lib/tokens";
import { jsonResponse, Redirect, TEST_ENV, TEST_TOKEN_SETTINGS } from "../../test/env";
import { flushEffects, mount, textOf, unmount, type Node } from "../../test/mini-react";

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

const { TogepyBubble } = await import("./TogepyBubble");
const { CurrentPatientProvider } = await import("./CurrentPatient");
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

const NAME = "נועה דמו לוי";
const PATIENT = { patient_id: "patient-1", display_name: NAME, treatment_approaches: [], focus_topics: [], index_event: null };
let nameStatus = 200;
let slots: object[] = [];
let saved: object | null = null;
let slotsStatus = 200;
let briefStatus = 200;
const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
  // The browser's session check: the real route answers it.
  if (url === "/session") return sessionRoute(new Request("http://localhost/session", init));
  if (url.includes("/slots")) return jsonResponse(slots, slotsStatus);
  if (init?.method === "POST") return jsonResponse(brief(inMinutes(0)));
  if (url.endsWith("/patients/patient-1")) return jsonResponse(PATIENT, nameStatus);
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
  vi.stubGlobal("window", { location: { pathname: "/therapist", replace: vi.fn() } });
  fetchMock.mockClear();
  redirect.mockClear();
  token = therapist;
  refused = false;
  briefStatus = 200;
  nameStatus = 200;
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
let conversation: ReturnType<typeof useConversation>;
function Probe() {
  conversation = useConversation();
  return null;
}
const turns = () => conversation.getState().turns;
const wait = async (minutes = 0) => {
  await vi.advanceTimersByTimeAsync(minutes * MINUTE);
  await vi.dynamicImportSettled();
};
/** A page load: mounts the card and lets the first check finish. */
async function open() {
  // As in the therapist layout: the card reaches the conversation.
  const screen = mount(
    <ConversationProvider owner="therapist-demo" checkTimeoutMs={1000}>
      <CurrentPatientProvider>
        <Probe />
        <TogepyBubble owner="therapist-demo" maxMessages={12} />
      </CurrentPatientProvider>
    </ConversationProvider>,
  );
  screen.nodes();
  flushEffects();
  await wait();
  return screen;
}
const card = (screen: Screen) => screen.nodes().find((n) => n.type === "aside");
const inside = (node: Node): Node[] => [node, ...node.children.flatMap((child) => (typeof child === "string" ? [] : inside(child)))];
const actions = (screen: Screen) =>
  inside(card(screen)!).filter((n) => n.type === "a" || n.type === "button").map((n) => (n.props["aria-label"] as string | undefined) ?? textOf(n));
const win = (screen: Screen) => screen.nodes().find((n) => n.props.role === "dialog");

const PREPARE = "הכנת תקציר";
const SHOW = "הצגת התקציר";
const SNOOZE = "הזכר לי עוד 5 דק׳";
const CLOSE = "סגירת התזכורת";
const DONE = "התקציר בצ'אט";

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
    expect(textOf(card(screen)!)).toBe(`בעוד 60 דקות${NAME} · 15:02${PREPARE}${SNOOZE}`);
  });

  it("offers a brief, a snooze and a close between 60 and 10 minutes before", async () => {
    slots = [slot(45)];
    const screen = await open();
    expect(textOf(card(screen)!)).toContain(`בעוד 45 דקות${NAME} · 14:45`);
    expect(actions(screen)).toEqual([PREPARE, SNOOZE, CLOSE]);
  });

  it.each([
    [10, [PREPARE, SNOOZE, CLOSE]],
    [5, [PREPARE, SNOOZE, CLOSE]],
    [4, [PREPARE, CLOSE]],
  ])("says the real minutes, and offers a snooze only while 5 are left: %i", async (minutes, buttons) => {
    slots = [slot(minutes)];
    const screen = await open();
    expect(textOf(card(screen)!)).toContain(`בעוד ${minutes} דקות`);
    expect(actions(screen)).toEqual(buttons);
  });

  it("shows the full name without a click, and says it to a screen reader", async () => {
    slots = [slot(10)];
    const screen = await open();
    expect(textOf(card(screen)!)).toContain(NAME);
    expect(textOf(screen.nodes().find((n) => n.props.role === "status")!)).toBe(`תזכורת: פגישה עם ${NAME}, בשעה 14:10`);
  });

  it("still says when, when the name cannot be read", async () => {
    nameStatus = 500;
    slots = [slot(10)];
    expect(textOf(card(await open())!)).toContain("בעוד 10 דקותהפגישה הבאה · 14:10");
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

  it("test_no_card_while_a_session_is_in_progress_and_it_comes_when_that_ends", async () => {
    slots = [slot(-40), slot(20)];
    const screen = await open();
    expect(card(screen)).toBeUndefined();
    await wait(9);
    expect(card(screen)).toBeUndefined();
    await wait(1); // 50 minutes after its start
    expect(textOf(card(screen)!)).toContain("14:20");
  });

  it("a cancelled or free slot that is running holds nothing back", async () => {
    slots = [slot(-20, { status: "cancelled" }), slot(-10, { status: "free", patient_id: null }), slot(40)];
    expect(card(await open())).toBeDefined();
  });

  it("shows one card at a time: the nearest", async () => {
    slots = [slot(40), slot(20)];
    const screen = await open();
    expect(screen.nodes().filter((n) => n.type === "aside")).toHaveLength(1);
    expect(textOf(card(screen)!)).toContain("14:20");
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

describe("back-to-back meetings: a session is in progress and the next one is near", () => {
  const OTHER = "איתי דמו כהן";
  const bubble = (screen: Screen) => screen.nodes().find((n) => n.props["data-togepy-bubble"] !== undefined)!;
  const dot = (screen: Screen) => screen.nodes().some((n) => n.props["data-badge"] !== undefined);
  const press = (screen: Screen) => (bubble(screen).props.onClick as () => void)();
  /** Nothing that can be seen or heard of the next meeting. */
  const quiet = (screen: Screen) => {
    expect(card(screen)).toBeUndefined();
    expect(screen.text()).not.toContain(NAME);
    expect(screen.nodes().filter((n) => n.props.role === "status").map(textOf).join("")).toBe("");
  };
  /** The running session is patient 2's, and ends in 5 minutes; the next is patient 1's. */
  const running = (next: number) => [slot(-45, { patient_id: "patient-2" }), slot(next)];

  it("test_only_the_dot_shows_from_10_minutes_before", async () => {
    slots = [slot(-30, { patient_id: "patient-2" }), slot(11)];
    const screen = await open();
    quiet(screen);
    expect(dot(screen)).toBe(false);
    await wait(1);
    quiet(screen);
    expect(dot(screen)).toBe(true);
  });

  it("test_a_click_shows_the_card_of_the_next_patient_and_the_next_click_opens_the_chat", async () => {
    slots = running(8);
    const screen = await open();
    expect(bubble(screen).props["aria-label"]).toBe("הצגת התזכורת לפגישה הבאה");
    press(screen);
    expect(textOf(card(screen)!)).toContain(NAME);
    expect(textOf(card(screen)!)).not.toContain(OTHER);
    expect(win(screen)).toBeUndefined();
    expect(dot(screen)).toBe(false);
    await wait(1);
    expect(card(screen)).toBeDefined();
    press(screen);
    expect(win(screen)).toBeDefined();
  });

  it("test_with_the_chat_open_there_is_only_the_dot_and_the_click_shows_the_card", async () => {
    slots = [slot(-30, { patient_id: "patient-2" }), slot(11)];
    const screen = await open();
    press(screen);
    expect(win(screen)).toBeDefined();
    await wait(1);
    quiet(screen);
    expect(win(screen)).toBeDefined();
    expect(dot(screen)).toBe(true);
    press(screen);
    expect(win(screen)).toBeUndefined();
    expect(textOf(card(screen)!)).toContain(NAME);
  });

  it("test_when_the_session_ends_first_the_card_comes_by_itself", async () => {
    slots = running(8);
    const screen = await open();
    await wait(4);
    quiet(screen);
    await wait(1);
    expect(textOf(card(screen)!)).toContain(NAME);
    expect(dot(screen)).toBe(true);
  });

  it("the longest session counts when two overlap", async () => {
    slots = [slot(-45), slot(-20), slot(9)];
    const screen = await open();
    await wait(6);
    quiet(screen);
  });

  it("a snooze during the session comes back as the dot", async () => {
    slots = [slot(-30), slot(10)];
    const screen = await open();
    press(screen);
    screen.click(SNOOZE);
    expect(dot(screen)).toBe(false);
    await wait(5);
    quiet(screen);
    expect(dot(screen)).toBe(true);
  });

  it("shows nothing on the chat page, where there is no dot", async () => {
    pathname = "/therapist/assistant";
    slots = running(8);
    const screen = await open();
    quiet(screen);
    await wait(5);
    expect(textOf(card(screen)!)).toContain(NAME);
  });

  it.each([
    ["before the click", false],
    ["after the click", true],
  ])("test_another_therapist_gets_no_dot_card_or_name_%s", async (_, clicked) => {
    slots = running(8);
    const screen = await open();
    if (clicked) press(screen);
    token = signToken({ role: "therapist", therapistId: "therapist-other", displayName: "אחר" }, TEST_TOKEN_SETTINGS, NOW);
    await wait(6);
    expect(screen.text()).toBe("");
    expect(dot(screen)).toBe(false);
  });

  it("test_the_session_end_shows_no_name_before_the_server_confirms_the_therapist", async () => {
    slots = running(8);
    const screen = await open();
    await wait(4.5);
    const routed = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation((url, init) => (url === "/session" ? new Promise<Response>(() => {}) : routed(url, init)));
    await wait(1);
    quiet(screen);
    fetchMock.mockImplementation(routed);
  });
});

describe("the close button", () => {
  it("is an X icon with a name of its own and a 44px target", async () => {
    slots = [slot(45)];
    const screen = await open();
    const close = screen.find(CLOSE)!;
    expect(close.props["aria-label"]).toBe(CLOSE);
    expect(textOf(close)).toBe("");
    expect(screen.nodes().some((n) => n.type === "svg" && n.props["aria-hidden"] === "true")).toBe(true);
    const css = readFileSync(new URL("./reminder.module.css", import.meta.url), "utf8");
    expect(css).toMatch(/\.actions \.close \{[^}]*inline-size: var\(--tap\);[^}]*block-size: var\(--tap\);/);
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
    expect(textOf(card(screen)!)).toContain(`בעוד יומיים ו-3 שעות${NAME} · יום חמישי, 10 בדצמבר, 17:00`);
    expect(actions(screen)).toEqual([PREPARE, SNOOZE, CLOSE]);
    expect(screen.nodes().some((n) => n.props.role === "status" && textOf(n).includes("ביום חמישי, 10 בדצמבר, בשעה 17:00"))).toBe(true);
  });

  it("shows hours and minutes on the same day", async () => {
    slots = [slot(135)];
    expect(textOf(card(await open())!)).toContain(`בעוד שעתיים ו-15 דקות${NAME} · יום שלישי, 8 בדצמבר, 16:15`);
  });

  it("changes to the short text 60 minutes before", async () => {
    slots = [slot(61)];
    const screen = await open();
    expect(textOf(card(screen)!)).toContain("בעוד שעה ודקה");
    await wait(1);
    expect(textOf(card(screen)!)).toContain(`בעוד 60 דקות${NAME} · 15:01`);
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

  it.each([
    [1, "דקה"],
    [2, "2 דקות"],
    [60, "60 דקות"],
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
  it.each([45, 12, 7])("a snooze at %i minutes shows the card again in 5 minutes, also after a reload", async (minutes) => {
    slots = [slot(minutes)];
    (await open()).click(SNOOZE);
    const screen = await open();
    expect(card(screen)).toBeUndefined();
    await wait(4);
    expect(card(screen)).toBeUndefined();
    await wait(1);
    expect(textOf(card(screen)!)).toContain(`בעוד ${minutes - 5} דקות`);
  });

  it("comes back on time, not at the next whole minute", async () => {
    slots = [slot(45)];
    const screen = await open();
    await wait(0.5);
    screen.click(SNOOZE);
    await wait(4.9);
    expect(card(screen)).toBeUndefined();
    await wait(0.1);
    expect(card(screen)).toBeDefined();
  });

  it("test_a_snoozed_card_never_comes_back_for_another_therapist", async () => {
    slots = [slot(45)];
    const screen = await open();
    screen.click(SNOOZE);
    token = signToken({ role: "therapist", therapistId: "therapist-other", displayName: "אחר" }, TEST_TOKEN_SETTINGS, NOW);
    await wait(6);
    expect(screen.text()).toBe("");
  });

  it.each([
    ["another therapist is logged in", () => (token = signToken({ role: "therapist", therapistId: "therapist-other", displayName: "אחר" }, TEST_TOKEN_SETTINGS, NOW))],
    ["the session ended", () => (token = undefined)],
  ])("test_the_name_is_not_shown_for_a_moment_when_a_snooze_ends_and_%s", async (_, change) => {
    slots = [slot(45)];
    const screen = await open();
    await wait(0.5);
    screen.click(SNOOZE);
    await wait(4.9); // the last whole minute was checked for the same therapist
    change();
    // The session check is slow: until it answers nothing is shown.
    const routed = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation((url, init) => (url === "/session" ? new Promise<Response>(() => {}) : routed(url, init)));
    await wait(0.2);
    expect(screen.text()).toBe("");
    fetchMock.mockImplementation(routed);
  });

  it("test_what_is_remembered_in_the_browser_is_ids_and_times_only", async () => {
    slots = [slot(45)];
    (await open()).click(SNOOZE);
    expect(JSON.parse(localStorage.getItem("tb_reminder_choices")!)).toEqual({
      "slot-45:patient-1": { choice: "snoozed", until: NOW + 5 * MINUTE, startsAt: NOW + 45 * MINUTE },
    });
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
  it.each([
    ["no brief", null, PREPARE],
    ["a brief from yesterday", brief("2026-12-07T12:00:00Z"), PREPARE],
    ["a brief from today", brief("2026-12-08T05:00:00Z"), SHOW],
  ])("with %s reads %s", async (_, existing, label) => {
    saved = existing;
    slots = [slot(45)];
    expect(actions(await open())[0]).toBe(label);
  });

  it("opens the window and shows the brief there, with the name, and no other page", async () => {
    slots = [slot(45)];
    const screen = await open();
    screen.click(PREPARE);
    expect(win(screen)).toBeDefined();
    await wait();
    expect(posts()).toBe(1);
    expect(turns()).toMatchObject([{ content: `התקציר לפני הפגישה עם ${NAME}:`, answer: { patientId: "patient-1" } }]);
    expect(textOf(win(screen)!)).toContain(`התקציר לפני הפגישה עם ${NAME}:`);
    expect(localStorage.getItem("tb_brief_request")).toBeNull();
  });

  it("test_is_off_while_the_patient_page_writes_that_brief", async () => {
    slots = [slot(45)];
    const screen = await open();
    const done = holdBrief("patient-1");
    expect(screen.find(PREPARE)!.props.disabled).toBe(true);
    done();
    expect(screen.find(PREPARE)!.props.disabled).toBe(false);
  });

  it("can write a new one after the saved brief was deleted", async () => {
    slots = [slot(45)];
    const screen = await open();
    screen.click(PREPARE);
    await wait();
    conversation.reset();
    saved = null; // deleted on the patient page
    await wait(1);
    expect(actions(screen)[0]).toBe(PREPARE);
  });

  it("shows a brief of today without writing another one", async () => {
    saved = brief("2026-12-08T05:00:00Z");
    slots = [slot(45)];
    const screen = await open();
    screen.click(SHOW);
    await wait();
    expect(posts()).toBe(0);
    expect(turns()).toMatchObject([{ answer: { patientId: "patient-1", brief: { generatedAt: "2026-12-08T05:00:00Z" } } }]);
  });

  it("test_one_brief_is_written_also_after_new_chat_and_before_the_next_check", async () => {
    slots = [slot(45)];
    const screen = await open();
    screen.click(PREPARE);
    await wait();
    saved = brief(inMinutes(0));
    conversation.reset();
    expect(actions(screen)[0]).toBe(SHOW);
    screen.click(SHOW);
    await wait();
    expect(posts()).toBe(1);
    expect(turns()).toHaveLength(1);
  });

  const section = async () => {
    const screen = mount(<BriefSection patientId="patient-1" saved={null} loadFailed={false} noteIds={[]} />);
    screen.nodes();
    flushEffects();
    await wait();
    return screen;
  };

  it("the home page's request creates the brief once: a reload does not create it again", async () => {
    putBriefRequest("patient-1", "create");
    await section();
    expect(posts()).toBe(1);
    await section();
    expect(posts()).toBe(1);
  });

  it("the home page's request only shows a brief that exists", async () => {
    putBriefRequest("patient-1", "show");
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

describe("the card on the chat screen", () => {
  beforeEach(() => {
    pathname = "/therapist/assistant";
    slots = [slot(45)];
  });
  const openInChat = open;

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

  it("test_the_button_is_off_while_the_chat_writes_a_brief", async () => {
    const screen = await openInChat();
    let respond!: (response: Response) => void;
    fetchMock.mockImplementationOnce(() => new Promise<Response>((resolve) => (respond = resolve)));
    screen.click(PREPARE);
    await wait();
    pathname = "/therapist";
    expect(screen.find(PREPARE)!.props.disabled).toBe(true);
    respond(jsonResponse({}, 500));
    await wait(1);
    expect(screen.find(PREPARE)!.props.disabled).toBe(false); // it failed: free again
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

  it("shows the card at the top of the page, with no bubble", async () => {
    const screen = await openInChat();
    expect(card(screen)).toBeDefined();
    expect(screen.nodes().some((n) => n.props["data-togepy-bubble"] !== undefined)).toBe(false);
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

  it("cannot be pressed again once the brief is in the chat, before the next check", async () => {
    const screen = await openInChat();
    screen.click(PREPARE);
    await wait();
    expect(screen.find(PREPARE)).toBeUndefined();
    expect(screen.find(DONE)!.props.disabled).toBe(true);
    expect(() => screen.click(DONE)).toThrow("disabled");
    expect(posts()).toBe(1);
  });

  it("on another screen opens the window, where the brief is", async () => {
    const screen = await openInChat();
    screen.click(PREPARE);
    await wait();
    pathname = "/therapist/patients";
    screen.click(DONE);
    expect(win(screen)).toBeDefined();
    await wait();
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
    slots = [slot(50, { patient_id: "patient-2" })];
    await wait(1);
    expect(screen.find(DONE)).toBeUndefined();
    expect(screen.find(PREPARE)!.props.disabled).toBe(false);
  });
});

describe("the check", () => {
  it("reads the appointment, the brief and the full name, and nothing else of the patient", async () => {
    slots = [slot(45)];
    const result = await nextSessionAction();
    expect(result).toEqual({
      ok: true,
      session: {
        slotId: "slot-45",
        patientId: "patient-1",
        name: NAME,
        startsAt: NOW + 45 * MINUTE,
        date: "יום שלישי, 8 בדצמבר",
        time: "14:45",
        briefToday: false,
        windowMinutes: 60, quietUntil: null,
      },
    });
    const urls = fetchMock.mock.calls.map(([url]) => new URL(url).pathname);
    expect(urls).toEqual(["/slots", "/patients/patient-1/brief", "/patients/patient-1"]);
  });

  it("takes the earliest appointment, and asks for the next hour and what may still be running", async () => {
    slots = [slot(50), slot(25)];
    expect(await nextSessionAction()).toMatchObject({ session: { slotId: "slot-25" } });
    const query = new URL(fetchMock.mock.calls[0][0]).searchParams;
    expect([query.get("from"), query.get("to")]).toEqual(["2026-12-08T00:00:00Z", "2026-12-08T13:00:00Z"]);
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

describe("the card's styles", () => {
  it("use logical CSS properties only", () => {
    expect(readFileSync(new URL("./reminder.module.css", import.meta.url), "utf8")).not.toMatch(/\b(left|right)\b/);
  });
});

const { holdBrief } = await import("../../lib/brief-pending");
const { briefView } = await import("../../lib/brief");
