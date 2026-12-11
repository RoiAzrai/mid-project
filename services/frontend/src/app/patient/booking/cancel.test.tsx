// Cancelling from the booking grid, click by click. The real cancel action runs; only fetch is fake.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Appointment } from "../../../lib/api/schemas";
import { buildWeek } from "../../../lib/week";
import { jsonResponse, TEST_ENV, TEST_TOKEN_SETTINGS } from "../../../test/env";
import { signToken } from "../../../lib/tokens";
import { mount, settle, textOf } from "../../../test/mini-react";

const token = signToken(
  { role: "patient", therapistId: "therapist-demo", patientId: "patient-1", displayName: "נועה דמו" },
  TEST_TOKEN_SETTINGS,
);
const refresh = vi.fn();
vi.mock("react", async (original) => ({ ...(await original<typeof import("react")>()), ...(await import("../../../test/mini-react")).hooks }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => ({ name: "tb_session", value: token }) }) }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }), redirect: () => {} }));

const { BookingScreen } = await import("./BookingScreen");
const { CancelControl } = await import("../UpcomingAppointments");

const TZ = "Asia/Jerusalem";
const NOW = new Date("2026-12-09T10:00:00Z"); // Wednesday 12:00 in Israel
const appointment = (id: string, start: string, end: string): Appointment => ({ slot_id: id, start_time: start, end_time: end, status: "booked" });
const week = buildWeek({
  startDate: "2026-12-06",
  timeZone: TZ,
  now: NOW,
  open: [],
  mine: [
    appointment("2026-12-10T07:00:00Z", "2026-12-10T07:00:00Z", "2026-12-10T07:50:00Z"), // Thursday 09:00
    appointment("2026-12-10T09:00:00Z", "2026-12-10T09:00:00Z", "2026-12-10T09:50:00Z"), // Thursday 11:00
  ],
});
const NINE = "יום חמישי, 10 בדצמבר, 09:00 עד 09:50, התור שלי";
const ELEVEN = "יום חמישי, 10 בדצמבר, 11:00 עד 11:50, התור שלי";
const ASK = /^ביטול התור: /;
const YES = "כן, לבטל את התור";

let fetchMock: ReturnType<typeof vi.fn>;
const screen = () => mount(<BookingScreen week={week} caption="x" timeZone={TZ} therapistName={null} />);
type Screen = ReturnType<typeof screen>;
const live = (view: Screen) => textOf(view.nodes().find((n) => n.props["aria-live"] === "polite")!);
const panelOpen = (view: Screen) => view.nodes().some((n) => n.props["aria-label"] === "ביטול תור קיים");
const cancelFrom = async (view: Screen) => {
  view.click(NINE);
  view.click(ASK);
  view.click(YES);
  await settle();
};

beforeEach(() => {
  for (const [key, value] of Object.entries(TEST_ENV)) vi.stubEnv(key, value);
  fetchMock = vi.fn(async () => jsonResponse({ slot_id: "s", start_time: "2026-12-10T07:00:00Z", end_time: "2026-12-10T07:50:00Z" }));
  vi.stubGlobal("fetch", fetchMock);
  refresh.mockClear();
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("cancelling from the booking grid", () => {
  it("my own button opens a panel with the day and time, and calls nothing", () => {
    const view = screen();
    expect(panelOpen(view)).toBe(false);
    view.click(NINE);
    expect(panelOpen(view)).toBe(true);
    expect(view.text()).toContain("התור שלך: יום חמישי, 10 בדצמבר, 09:00–09:50");
    // Its own left-to-right run, so the start reads first.
    expect(view.nodes().some((n) => n.type === "bdi" && n.props.dir === "ltr" && textOf(n) === "09:00–09:50")).toBe(true);
    expect(view.find("קביעת התור")).toBeUndefined();
    expect(view.find(NINE)!.props["aria-pressed"]).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("two steps: the first click only asks", () => {
    const view = screen();
    view.click(NINE);
    expect(view.find(YES)).toBeUndefined();
    view.click(ASK);
    expect(view.find(YES)).toBeDefined();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("the second click cancels that slot once", async () => {
    await cancelFrom(screen());
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(`http://appointments.test:8001/slots/${encodeURIComponent("2026-12-10T07:00:00Z")}/booking`);
    expect(init.method).toBe("DELETE");
  });

  it("success: announces it in the live region, closes the panel and refreshes the grid", async () => {
    const view = screen();
    await cancelFrom(view);
    expect(live(view)).toContain("התור בוטל: יום חמישי, 10 בדצמבר, 09:00–09:50.");
    // The range is its own left-to-right run, so the RTL line does not read "09:50–09:00".
    const run = view.nodes().find((n) => n.type === "bdi" && textOf(n).includes("–"));
    expect(run?.props.dir).toBe("ltr");
    expect(textOf(run!)).toBe("09:00–09:50");
    expect(live(view)).not.toContain("Google");
    expect(panelOpen(view)).toBe(false);
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it.each([
    [403, "אין לך הרשאה לבטל את התור הזה."],
    [404, "לא ניתן לבטל את התור. הנתונים עודכנו."],
    [409, "לא ניתן לבטל את התור. הנתונים עודכנו."],
  ])("%i: a fixed Hebrew message, no server text, no id, and a refresh", async (status, message) => {
    fetchMock.mockImplementation(async () => jsonResponse({ detail: "secret slot 2026-12-10T07:00:00Z patient-1" }, status));
    const view = screen();
    await cancelFrom(view);
    expect(live(view)).toBe(message);
    expect(view.text()).not.toMatch(/secret|patient-1|2026-12-10T/);
    expect(view.text().split(message)).toHaveLength(2); // shown once
    expect(panelOpen(view)).toBe(false);
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("another of my appointments starts again at the first step", () => {
    const view = screen();
    view.click(NINE);
    view.click(ASK);
    view.click(ELEVEN);
    expect(view.find(YES)).toBeUndefined();
    expect(view.find(ASK)).toBeDefined();
  });

  it("חזרה closes the panel without a call", () => {
    const view = screen();
    view.click(NINE);
    view.click("חזרה");
    expect(panelOpen(view)).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("picking another cell clears the message", async () => {
    const view = screen();
    await cancelFrom(view);
    view.click(ELEVEN);
    expect(live(view)).toBe("");
  });
});

describe("the home page cancel control, without a result handler", () => {
  it("still shows its own error and refreshes", async () => {
    fetchMock.mockImplementation(async () => jsonResponse({}, 409));
    const view = mount(<CancelControl slotId="2026-12-10T07:00:00Z" when="x" />);
    view.click(ASK);
    view.click(YES);
    await settle();
    expect(view.text()).toContain("לא ניתן לבטל את התור. הנתונים עודכנו.");
    expect(refresh).toHaveBeenCalledTimes(1);
  });
});
