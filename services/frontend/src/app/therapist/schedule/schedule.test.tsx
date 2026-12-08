import { renderToStaticMarkup } from "react-dom/server";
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

const pageModule = await import("./page");
const Page = pageModule.default;

const ERROR_TEXT = "לא הצלחנו לטעון את סיכום השבוע. נסו שוב בעוד רגע.";
const EMPTY_TEXT = "אין פגישות מתוכננות בשבוע זה";
const render = async (week?: string) => renderToStaticMarkup(await Page({ searchParams: Promise.resolve({ week }) }));

const slot = {
  slot_id: "2026-12-07T07:00:00Z",
  start_time: "2026-12-07T07:00:00Z",
  end_time: "2026-12-07T07:50:00Z",
  status: "booked",
  published: true,
  patient_id: "patient-1",
};
const side = { granted: false, updated_at: null };
const patient = {
  patient_id: "patient-1",
  display_name: "נועה דמו",
  treatment_approaches: [],
  focus_topics: [],
  index_event: "SECRET-EVENT",
  consent: { patient: side, therapist: side },
};
let fetchMock: ReturnType<typeof vi.fn>;
const serve = (slots: unknown, patients: unknown = [patient]) =>
  fetchMock.mockImplementation(async (url: string) => jsonResponse(url.includes("/slots") ? slots : patients));

beforeEach(() => {
  for (const [key, value] of Object.entries(TEST_ENV)) vi.stubEnv(key, value);
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-07T09:00:00Z"));
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("the weekly schedule page", () => {
  it("asks for this week's slots and the patients with the therapist's token", async () => {
    serve([slot]);
    await render();
    const urls = fetchMock.mock.calls.map(([url]) => decodeURIComponent(url));
    expect(urls).toContain(
      "http://appointments.test:8001/slots?from=2026-12-06T00:00:00+02:00&to=2026-12-13T00:00:00+02:00",
    );
    expect(urls).toContain("http://records.test:8002/patients");
    for (const [, init] of fetchMock.mock.calls) expect(init.headers.Authorization).toBe(`Bearer ${token}`);
    expect(pageModule.dynamic).toBe("force-dynamic");
  });

  it("shows the week grid, Sunday to Thursday, with the appointment and its link", async () => {
    serve([slot]);
    const html = await render();
    expect(html).toContain(">סיכום שבוע</h1>");
    expect(html).toContain("--days:5");
    expect(html).toContain("יום ראשון");
    expect(html).not.toContain("יום שישי");
    expect(html).toMatch(/<bdi dir="ltr"[^>]*>09:00–09:50<\/bdi>/);
    expect(html).toContain("נועה דמו");
    expect(html).toContain('href="/therapist/patients/patient-1"');
    expect(html).toContain("מקרא");
    expect(html).not.toContain("SECRET-EVENT");
    expect(html).not.toContain(EMPTY_TEXT);
  });

  it("says so when nothing is booked this week, and still shows the open slots", async () => {
    serve([{ ...slot, slot_id: "x", start_time: "2026-12-08T07:00:00Z", end_time: "2026-12-08T07:50:00Z", status: "free", patient_id: null }]);
    const html = await render();
    expect(html).toContain(EMPTY_TEXT);
    expect(html).toContain('data-state="open"');
    expect(html).not.toContain('data-state="booked"');
  });

  it("mutes this week's ended appointment and hides its past free slot", async () => {
    vi.setSystemTime(new Date("2026-12-07T09:00:00Z"));
    serve([slot, { ...slot, slot_id: "y", start_time: "2026-12-06T07:00:00Z", end_time: "2026-12-06T07:50:00Z", status: "free", patient_id: null }]);
    const html = await render();
    expect(html).toContain("מתוכנן, עבר, נועה דמו");
    expect(html).not.toContain('data-state="open"');
  });

  it("notes an appointment the grid cannot place, and does not call that week empty", async () => {
    serve([{ ...slot, start_time: "2026-12-07T07:30:00Z", end_time: "2026-12-07T08:20:00Z" }]);
    const html = await render();
    expect(html).toContain("פגישות מחוץ לשעות הטבלה");
    expect(html).toContain("09:30–10:20");
    expect(html).not.toContain(EMPTY_TEXT);
    expect(html).not.toContain('data-state="booked"');
  });

  it("has no off-grid note when every appointment is in the grid", async () => {
    serve([slot]);
    expect(await render()).not.toContain("פגישות מחוץ לשעות הטבלה");
  });

  it("never goes before the current week: the previous button is disabled", async () => {
    serve([]);
    const html = await render("-1");
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>.*השבוע הקודם/);
    expect(html).toContain('href="/therapist/schedule?week=1"');
    expect(html).not.toContain("week=-");
  });

  it("links back from a later week", async () => {
    serve([]);
    const html = await render("2");
    expect(html).toContain('href="/therapist/schedule?week=1"');
    expect(html).toContain('href="/therapist/schedule?week=3"');
    expect(decodeURIComponent(fetchMock.mock.calls[0][0])).toContain("from=2026-12-20T00:00:00+02:00");
  });

  it("401 sends the user to /login", async () => {
    fetchMock.mockImplementation(async () => jsonResponse({}, 401));
    await expect(render()).rejects.toMatchObject({ url: "/login?error=expired" });
  });

  it.each([403, 422, 500])("%i: a fixed Hebrew alert, never the service's body", async (status) => {
    fetchMock.mockImplementation(async () => jsonResponse({ detail: "RAW-BODY" }, status));
    const html = await render();
    expect(html).toContain(ERROR_TEXT);
    expect(html).toContain('role="alert"');
    expect(html).not.toContain("RAW-BODY");
    expect(html).not.toContain(EMPTY_TEXT);
  });

  it("shows the same alert when only the patients call fails, or a response is malformed", async () => {
    fetchMock.mockImplementation(async (url: string) =>
      url.includes("/slots") ? jsonResponse([slot]) : jsonResponse({ detail: "RAW-BODY" }, 500),
    );
    expect(await render()).toContain(ERROR_TEXT);
    serve([{ detail: "RAW-BODY" }]);
    const html = await render();
    expect(html).toContain(ERROR_TEXT);
    expect(html).not.toContain("RAW-BODY");
  });
});
