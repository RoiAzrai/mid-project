import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { signToken } from "../../../lib/tokens";
import { jsonResponse, Redirect, TEST_ENV, TEST_TOKEN_SETTINGS } from "../../../test/env";

const token = signToken({ role: "therapist", therapistId: "therapist-demo", displayName: "דנה דמו" }, TEST_TOKEN_SETTINGS);
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => ({ name: "tb_session", value: token }) }) }));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw new Redirect(url);
  },
}));

const { cancelSlotAction, openSlotAction, setSlotPublishedAction } = await import("./actions");

const SLOT_ID = "2026-12-14T07:00:00Z"; // Monday of next week, 09:00 in Israel
const SLOT = {
  slot_id: SLOT_ID,
  start_time: SLOT_ID,
  end_time: "2026-12-14T07:50:00Z",
  status: "free",
  published: true,
  patient_id: null,
};
const NEXT_MONDAY = { week: 1, date: "2026-12-14", hour: 9 };
const GENERIC = "אירעה שגיאה. נסו שוב.";
const REFUSED = "לא ניתן לבצע את הפעולה על השעה הזו. ייתכן שהיא כבר עברה.";
const MISSING = "השעה לא נמצאה. הנתונים עודכנו.";
const CONFLICT =
  "לא ניתן לבצע את הפעולה: ייתכן שהשעה חופפת לשעה אחרת, גם כזו שאינה מופיעה בטבלה, או שמצבה השתנה בינתיים. הנתונים עודכנו.";
const MESSAGES = [
  [403, "אין לך הרשאה לפעולה הזו."],
  [404, MISSING],
  [409, CONFLICT],
  [422, REFUSED],
  [500, GENERIC],
] as const;

let fetchMock: ReturnType<typeof vi.fn>;
let consoleSpies: ReturnType<typeof vi.spyOn>[];
const calls = () => fetchMock.mock.calls.map(([url, init]) => [init.method, url, init.body && JSON.parse(init.body)]);
const BASE = "http://appointments.test:8001/slots";
const ENCODED = encodeURIComponent(SLOT_ID);

const WRITES = [
  ["opening", () => openSlotAction(NEXT_MONDAY)],
  ["hiding", () => setSlotPublishedAction(SLOT_ID, false)],
  ["publishing", () => setSlotPublishedAction(SLOT_ID, true)],
  ["cancelling", () => cancelSlotAction(SLOT_ID)],
] as const;

beforeEach(() => {
  for (const [key, value] of Object.entries(TEST_ENV)) vi.stubEnv(key, value);
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-07T09:00:00Z")); // Monday 11:00 in Israel
  fetchMock = vi.fn(async () => jsonResponse(SLOT));
  vi.stubGlobal("fetch", fetchMock);
  consoleSpies = (["log", "info", "warn", "error", "debug"] as const).map((method) => vi.spyOn(console, method));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("opening an hour", () => {
  it("creates one published slot at that wall-clock hour, with the therapist's token", async () => {
    expect(await openSlotAction(NEXT_MONDAY)).toEqual({ ok: true });
    expect(calls()).toEqual([["POST", BASE, { start_time: "2026-12-14T09:00:00+02:00", published: true }]]);
    expect(fetchMock.mock.calls[0][1].headers.Authorization).toBe(`Bearer ${token}`);
  });

  it("accepts a later hour of today", async () => {
    expect(await openSlotAction({ week: 0, date: "2026-12-07", hour: 12 })).toEqual({ ok: true });
  });

  it.each([
    ["a date outside the visible week", { week: 1, date: "2026-12-21", hour: 9 }],
    ["a Friday", { week: 1, date: "2026-12-18", hour: 9 }],
    ["a malformed date", { week: 1, date: "2026-12-14T09", hour: 9 }],
    ["an hour before the grid", { ...NEXT_MONDAY, hour: 7 }],
    ["an hour after the grid", { ...NEXT_MONDAY, hour: 17 }],
    ["half an hour", { ...NEXT_MONDAY, hour: 9.5 }],
    ["a text hour", { ...NEXT_MONDAY, hour: "9" }],
    ["a past week", { week: -1, date: "2026-11-30", hour: 9 }],
    ["a fractional week", { ...NEXT_MONDAY, week: 1.5 }],
    ["a week far ahead", { week: 105, date: "2028-12-11", hour: 9 }],
    ["nothing", undefined],
  ])("refuses %s without calling the service", async (_, input) => {
    expect(await openSlotAction(input as never)).toEqual({ ok: false, message: REFUSED });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  // Named: the future-time check.
  it.each([
    ["an earlier day", { week: 0, date: "2026-12-06", hour: 16 }],
    ["an earlier hour today", { week: 0, date: "2026-12-07", hour: 9 }],
    ["the hour that starts now", { week: 0, date: "2026-12-07", hour: 11 }],
  ])("never opens %s", async (_, input) => {
    expect(await openSlotAction(input)).toEqual({ ok: false, message: REFUSED });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("sends only the start time and the flag, whatever else the browser adds", async () => {
    await openSlotAction({ ...NEXT_MONDAY, therapist_id: "other", patient_id: "p" } as never);
    expect(Object.keys(calls()[0][2])).toEqual(["start_time", "published"]);
  });
});

describe("hiding and publishing", () => {
  it.each([true, false])("puts published=%s on that slot", async (published) => {
    expect(await setSlotPublishedAction(SLOT_ID, published)).toEqual({ ok: true });
    expect(calls()).toEqual([["PUT", `${BASE}/${ENCODED}/publish`, { published }]]);
  });

  it("refuses a bad slot id, a non-boolean or a started slot without calling the service", async () => {
    expect(await setSlotPublishedAction("../x", true)).toEqual({ ok: false, message: MISSING });
    expect(await setSlotPublishedAction(SLOT_ID, "yes" as never)).toEqual({ ok: false, message: REFUSED });
    expect(await setSlotPublishedAction("2026-12-07T09:00:00Z", true)).toEqual({ ok: false, message: REFUSED });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("cancelling a free slot", () => {
  // The service's cancel also cancels a booked slot. Hiding first fails with 409 if a patient has booked
  // it, and a hidden slot cannot be booked, so the cancel that follows never takes a patient's booking.
  it("hides the slot first and only then cancels it", async () => {
    expect(await cancelSlotAction(SLOT_ID)).toEqual({ ok: true });
    expect(calls()).toEqual([
      ["PUT", `${BASE}/${ENCODED}/publish`, { published: false }],
      ["POST", `${BASE}/${ENCODED}/cancel`, undefined],
    ]);
  });

  it("never cancels a slot a patient booked in the meantime", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ detail: "RAW-BODY" }, 409));
    expect(await cancelSlotAction(SLOT_ID)).toEqual({ ok: false, message: CONFLICT });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("refuses a bad or started slot id without calling the service", async () => {
    expect(await cancelSlotAction("2026-12-14T07:00:00Z/booking")).toEqual({ ok: false, message: MISSING });
    expect(await cancelSlotAction("2026-12-07T07:00:00Z")).toEqual({ ok: false, message: REFUSED });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe.each(WRITES)("%s: failures", (_, write) => {
  it("401 goes to /login", async () => {
    fetchMock.mockResolvedValue(jsonResponse({}, 401));
    await expect(write()).rejects.toMatchObject({ url: "/login?error=expired" });
  });

  it.each(MESSAGES)("%i: a fixed Hebrew message, never the service's body, and no retry", async (status, message) => {
    fetchMock.mockResolvedValue(jsonResponse({ detail: "RAW-BODY" }, status));
    expect(await write()).toEqual({ ok: false, message });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    for (const spy of consoleSpies) expect(spy).not.toHaveBeenCalled();
  });

  it.each([new DOMException("t", "TimeoutError"), new TypeError("fetch failed")])("%s: the generic message", async (error) => {
    fetchMock.mockRejectedValue(error);
    expect(await write()).toEqual({ ok: false, message: GENERIC });
  });
});

it("never uses the console", () => {
  expect(readFileSync(new URL("./actions.ts", import.meta.url), "utf8")).not.toContain("console.");
});
