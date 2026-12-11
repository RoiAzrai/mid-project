// The pre-session reminder card. The real action runs; only fetch, the clock and the browser storage are fake.
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { signToken } from "../../lib/tokens";
import { jsonResponse, Redirect, TEST_ENV, TEST_TOKEN_SETTINGS } from "../../test/env";
import { flushEffects, mount, textOf } from "../../test/mini-react";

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
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn() }),
  redirect,
}));

const { SessionReminder } = await import("./SessionReminder");
const { nextSessionAction } = await import("./reminder-actions");
const { BriefSection } = await import("./patients/[id]/BriefSection");
const { putBriefRequest, timeLeftText } = await import("../../lib/reminder");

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
  const screen = mount(<SessionReminder />);
  screen.nodes();
  flushEffects();
  await wait();
  return screen;
}
const card = (screen: Screen) => screen.nodes().find((n) => n.type === "aside");
const actions = (screen: Screen) =>
  screen.nodes().filter((n) => n.type === "a" || n.type === "button").map(textOf);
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

  it("uses logical CSS properties only", () => {
    const css = readFileSync(new URL("./reminder.module.css", import.meta.url), "utf8");
    expect(css).toContain("position: fixed");
    expect(css).not.toMatch(/\b(left|right)\b/);
  });
});

const { briefView } = await import("../../lib/brief");
