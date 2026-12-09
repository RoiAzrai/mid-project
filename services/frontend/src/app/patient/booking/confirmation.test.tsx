// The banner after booking: the time range must read start–end in the RTL line.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { PatientSlot } from "../../../lib/api/schemas";
import { signToken } from "../../../lib/tokens";
import { buildWeek } from "../../../lib/week";
import { jsonResponse, TEST_ENV, TEST_TOKEN_SETTINGS } from "../../../test/env";
import { mount, settle, textOf } from "../../../test/mini-react";

const token = signToken(
  { role: "patient", therapistId: "therapist-demo", patientId: "patient-1", displayName: "נועה דמו" },
  TEST_TOKEN_SETTINGS,
);
vi.mock("react", async (original) => ({ ...(await original<typeof import("react")>()), ...(await import("../../../test/mini-react")).hooks }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => ({ name: "tb_session", value: token }) }) }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {} }), redirect: () => {} }));

const { BookingScreen } = await import("./BookingScreen");

const TZ = "Asia/Jerusalem";
const START = "2026-12-10T08:00:00Z"; // Thursday 10:00 in Israel
const END = "2026-12-10T08:50:00Z";
const free: PatientSlot = { slot_id: START, start_time: START, end_time: END };
const week = buildWeek({ startDate: "2026-12-06", timeZone: TZ, now: new Date("2026-12-09T10:00:00Z"), open: [free], mine: [] });

beforeEach(() => {
  for (const [key, value] of Object.entries(TEST_ENV)) vi.stubEnv(key, value);
  vi.stubGlobal("fetch", vi.fn(async () => jsonResponse({ slot_id: START, start_time: START, end_time: END, status: "booked" }, 201)));
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("the booking confirmation banner", () => {
  it("shows the time range in its own left-to-right run, start first", async () => {
    const view = mount(<BookingScreen week={week} caption="x" timeZone={TZ} therapistName={null} />);
    view.click(/^יום חמישי, 10 בדצמבר, 10:00 עד 10:50/);
    view.click("קביעת התור");
    await settle();
    const live = view.nodes().find((n) => n.props["aria-live"] === "polite")!;
    const run = view.nodes().find((n) => n.type === "bdi" && textOf(n).includes("–"));
    expect(run?.props.dir).toBe("ltr");
    expect(textOf(run!)).toBe("10:00–10:50");
    expect(textOf(live)).toContain("התור נקבע: יום חמישי, 10 בדצמבר, 10:00–10:50.");
  });
});
