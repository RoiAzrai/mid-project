import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { signToken } from "../../lib/tokens";
import { jsonResponse, Redirect, TEST_ENV, TEST_TOKEN_SETTINGS } from "../../test/env";

const token = signToken(
  { role: "patient", therapistId: "therapist-demo", patientId: "patient-1", displayName: "נועה דמו" },
  TEST_TOKEN_SETTINGS,
);
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => ({ name: "tb_session", value: token }) }) }));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw new Redirect(url);
  },
}));

const { bookSlotAction, cancelAppointmentAction } = await import("./actions");

const SLOT = "2026-12-10T07:00:00Z";
const APPOINTMENT = { slot_id: SLOT, start_time: SLOT, end_time: "2026-12-10T07:50:00Z", status: "booked" };
let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  for (const [key, value] of Object.entries(TEST_ENV)) vi.stubEnv(key, value);
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("booking", () => {
  it("201: returns the appointment's times, and sends no patient id", async () => {
    fetchMock.mockResolvedValue(jsonResponse(APPOINTMENT, 201));
    expect(await bookSlotAction(SLOT)).toEqual({ ok: true, slotId: SLOT, startTime: SLOT, endTime: "2026-12-10T07:50:00Z" });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(`http://appointments.test:8001/slots/${encodeURIComponent(SLOT)}/booking`);
    expect(init.method).toBe("POST");
    expect(init.body).toBeUndefined();
    expect(String(url)).not.toContain("patient-1");
  });

  it("409: the slot was taken", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ detail: "secret text" }, 409));
    expect(await bookSlotAction(SLOT)).toEqual({ ok: false, message: "השעה נתפסה, בחר שעה אחרת" });
  });

  it("404: the slot is not available", async () => {
    fetchMock.mockResolvedValue(jsonResponse({}, 404));
    expect(await bookSlotAction(SLOT)).toEqual({ ok: false, message: "השעה אינה זמינה" });
  });

  it("500 and a network failure: a generic Hebrew text, never the raw error", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ detail: "boom internal" }, 500));
    expect(await bookSlotAction(SLOT)).toEqual({ ok: false, message: "אירעה שגיאה. נסו שוב." });
    fetchMock.mockRejectedValue(new TypeError("fetch failed: ECONNREFUSED"));
    const result = await bookSlotAction(SLOT);
    expect(result).toEqual({ ok: false, message: "אירעה שגיאה. נסו שוב." });
  });

  it("401 from the service sends the user to /login", async () => {
    fetchMock.mockResolvedValue(jsonResponse({}, 401));
    await expect(bookSlotAction(SLOT)).rejects.toMatchObject({ url: "/login?error=expired" });
  });

  it("refuses a slot id that is not a slot id, without calling the service", async () => {
    expect(await bookSlotAction("../patients/x")).toMatchObject({ ok: false });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("cancelling", () => {
  it("200: ok", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ slot_id: SLOT, start_time: SLOT, end_time: SLOT }));
    expect(await cancelAppointmentAction(SLOT)).toEqual({ ok: true });
    expect(fetchMock.mock.calls[0][1].method).toBe("DELETE");
  });

  it("403: another patient's slot", async () => {
    fetchMock.mockResolvedValue(jsonResponse({}, 403));
    expect(await cancelAppointmentAction(SLOT)).toEqual({ ok: false, message: "אין לך הרשאה לבטל את התור הזה." });
  });

  it("409: nothing to cancel", async () => {
    fetchMock.mockResolvedValue(jsonResponse({}, 409));
    expect(await cancelAppointmentAction(SLOT)).toEqual({ ok: false, message: "לא ניתן לבטל את התור. הנתונים עודכנו." });
  });
});
