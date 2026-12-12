// The patient's consent screen, and the two consent actions. The service picks the side by the token's
// role, so what matters here is whose token, which patient and which appointment the request carries.
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { signToken } from "../../../lib/tokens";
import { jsonResponse, Redirect, TEST_ENV, TEST_TOKEN_SETTINGS } from "../../../test/env";
import { mount, settle, textOf } from "../../../test/mini-react";

const patientToken = signToken(
  { role: "patient", therapistId: "therapist-demo", patientId: "patient-1", displayName: "נועה דמו" },
  TEST_TOKEN_SETTINGS,
);
const therapistToken = signToken({ role: "therapist", therapistId: "therapist-demo", displayName: "דנה דמו" }, TEST_TOKEN_SETTINGS);
let token = patientToken;
vi.mock("react", async (original) => ({ ...(await original<typeof import("react")>()), ...(await import("../../../test/mini-react")).hooks }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => ({ name: "tb_session", value: token }) }) }));
const refresh = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh }),
  redirect: (url: string) => {
    throw new Redirect(url);
  },
}));

const pageModule = await import("./page");
const Page = pageModule.default;
const { setPatientConsentAction } = await import("../actions");
const { setTherapistConsentAction } = await import("../../therapist/actions");

const PAST = "2026-12-01T08:00:00Z";
const FUTURE = "2099-01-05T08:00:00Z";
const appointment = (start: string, status = "booked") => ({
  slot_id: start,
  start_time: start,
  end_time: start.replace(":00:00Z", ":50:00Z"),
  status,
});
const entry = (patient: boolean, therapist: boolean, locked = false) => ({ patient, therapist, locked });

const RECORDS = "http://records.test:8002/patients/patient-1/consents";
const APPOINTMENTS = "http://appointments.test:8001/patients/patient-1/appointments";
const urlOf = (slotId: string) => `${RECORDS}/${encodeURIComponent(slotId)}`;
const NOTICE =
  "ההסכמה היא לפגישה זו בלבד. אפשר לבטל אותה עד שההקלטה מועלית. אחרי ההעלאה לא ניתן לבטל את ההסכמה. רק המטפל/ת יכול/ה למחוק את ההקלטה, התמלול או הסיכום דרך האפליקציה.";
const GRANT = /^אני מסכים\/ה להקלטה/;
const WITHDRAW = /^ביטול ההסכמה שלי/;
const CONFIRM = "ביטול ההסכמה";
const CONFIRM_GIVE = "אישור ההסכמה";
const BACK = "חזרה";

let fetchMock: ReturnType<typeof vi.fn>;
const serve = (appointments: unknown[], consents: object = {}) =>
  fetchMock.mockImplementation(async (url: string, init: RequestInit) =>
    jsonResponse(init.method === "PUT" ? entry(true, true) : url === APPOINTMENTS ? appointments : consents),
  );
const puts = () => fetchMock.mock.calls.filter(([, init]) => init.method === "PUT");
const statuses = (screen: ReturnType<typeof mount>) => screen.nodes().filter((n) => n.props.role === "status").map(textOf);
const dialogOf = (screen: ReturnType<typeof mount>) => screen.nodes().find((n) => n.type === "dialog");
const allButtons = (screen: ReturnType<typeof mount>) => screen.nodes().filter((n) => n.type === "button");
/** The consent buttons only: each row's chevron toggle (aria-expanded) is not one of them. */
const buttons = (screen: ReturnType<typeof mount>) => allButtons(screen).filter((n) => n.props["aria-expanded"] === undefined);
const toggles = (screen: ReturnType<typeof mount>) => allButtons(screen).filter((n) => n.props["aria-expanded"] !== undefined);
const marks = (screen: ReturnType<typeof mount>) => screen.nodes().filter((n) => n.props.role === "img").map((n) => n.props["aria-label"] as string);

beforeEach(() => {
  for (const [key, value] of Object.entries(TEST_ENV)) vi.stubEnv(key, value);
  token = patientToken;
  fetchMock = vi.fn();
  serve([appointment(PAST)]);
  vi.stubGlobal("fetch", fetchMock);
  refresh.mockClear();
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("the patient's consent screen", () => {
  // Named: the patient's screen never asks for notes, recordings or transcripts.
  it("reads only the session patient's appointments and consents, uncached", async () => {
    await Page();
    expect(fetchMock.mock.calls.map(([url]) => url as string).sort()).toEqual([APPOINTMENTS, RECORDS]);
    expect(pageModule.dynamic).toBe("force-dynamic");
  });

  it("shows every booked appointment, past and upcoming, each with its own control", async () => {
    serve([appointment(PAST), appointment(FUTURE), appointment("2026-12-02T08:00:00Z", "cancelled")]);
    const screen = mount(await Page());
    const names = buttons(screen).map((n) => n.props["aria-label"] as string);
    expect(names).toHaveLength(2);
    expect(names[0]).toContain("5 בינואר");
    expect(names[1]).toContain("1 בדצמבר");
    expect(new Set(names).size).toBe(2);
  });

  it("shows the notice before any consent is given", async () => {
    expect(mount(await Page()).text()).toContain(NOTICE);
    expect(puts()).toEqual([]);
  });

  // Named: the patient changes only their own consent, of the appointment they chose.
  it.each([true, false])("sends only the choice, for that appointment, with the patient's token (%s)", async (give) => {
    serve([appointment(PAST), appointment(FUTURE)], { [FUTURE]: entry(!give, true), [PAST]: entry(!give, true) });
    const screen = mount(await Page());
    screen.click(give ? GRANT : WITHDRAW); // the first row: the later appointment
    screen.click(give ? CONFIRM_GIVE : CONFIRM);
    await settle();
    const [[url, init]] = puts();
    expect(puts()).toHaveLength(1);
    expect(url).toBe(urlOf(FUTURE));
    expect(JSON.parse(init.body)).toEqual({ consent: give });
    expect(init.headers.Authorization).toBe(`Bearer ${patientToken}`);
    expect(refresh).toHaveBeenCalledOnce();
  });

  it.each([
    [true, "ההסכמה להקלטה נשמרה"],
    [false, "ההסכמה להקלטה בוטלה"],
  ])("confirms a saved consent in a status message (%s), and no error", async (give, message) => {
    serve([appointment(PAST)], { [PAST]: entry(!give, true) });
    const screen = mount(await Page());
    expect(statuses(screen)).toEqual([]);
    screen.click(give ? GRANT : WITHDRAW);
    screen.click(give ? CONFIRM_GIVE : CONFIRM);
    await settle();
    expect(statuses(screen)).toEqual([message]);
    expect(screen.nodes().some((n) => n.props.role === "alert")).toBe(false);
  });

  it("shows no confirmation when saving fails", async () => {
    const screen = mount(await Page());
    fetchMock.mockImplementation(async () => jsonResponse({ detail: "RAW-BODY" }, 500));
    screen.click(GRANT);
    screen.click(CONFIRM_GIVE);
    await settle();
    expect(statuses(screen)).toEqual([]);
    expect(screen.nodes().some((n) => n.props.role === "alert")).toBe(true);
  });

  it("asks before giving: a modal dialog with the appointment and the notice, and nothing is sent", async () => {
    const screen = mount(await Page());
    expect(dialogOf(screen)).toBeUndefined();
    screen.click(GRANT);
    const dialog = dialogOf(screen)!;
    expect(dialog.props).toMatchObject({ role: "dialog", "aria-modal": "true", "aria-labelledby": "confirm-dialog-title" });
    expect(textOf(dialog)).toContain("אישור הסכמה להקלטה");
    expect(textOf(dialog)).toContain("1 בדצמבר");
    expect(textOf(dialog)).toContain(NOTICE);
    expect(screen.find(CONFIRM_GIVE)).toBeDefined();
    expect(puts()).toEqual([]);
  });

  it("asks before withdrawing, and says what it does", async () => {
    serve([appointment(PAST)], { [PAST]: entry(true, true) });
    const screen = mount(await Page());
    screen.click(WITHDRAW);
    expect(textOf(dialogOf(screen)!)).toContain("ביטול ההסכמה להקלטה");
    expect(screen.text()).toContain("לא ניתן יהיה להעלות הקלטה שלה, וקובץ שההעלאה שלו לא הושלמה יימחק.");
    expect(screen.find(CONFIRM)).toBeDefined();
    expect(puts()).toEqual([]);
  });

  // Named: no request on "חזרה" or Escape, for giving and for withdrawing.
  it.each([
    ["back button", true],
    ["Escape", true],
    ["back button", false],
    ["Escape", false],
  ])("sends nothing on %s (give: %s)", async (how, give) => {
    serve([appointment(PAST)], { [PAST]: entry(!give, true) });
    const screen = mount(await Page());
    screen.click(give ? GRANT : WITHDRAW);
    if (how === "Escape") {
      const event = { preventDefault: vi.fn() };
      (dialogOf(screen)!.props.onCancel as (e: object) => void)(event);
      expect(event.preventDefault).toHaveBeenCalled();
    } else screen.click(BACK);
    await settle();
    expect(dialogOf(screen)).toBeUndefined();
    expect(puts()).toEqual([]);
    expect(statuses(screen)).toEqual([]);
  });

  it("shows each side's state, and no control over the therapist's", async () => {
    serve([appointment(PAST)], { [PAST]: entry(false, true) });
    const screen = mount(await Page());
    // Icons with names, not words (the collapsed row and the open part each show the pair).
    expect(marks(screen)).toEqual(["ההסכמה שלך: לא ניתנה", "הסכמת המטפל/ת: ניתנה", "ההסכמה שלך: לא ניתנה", "הסכמת המטפל/ת: ניתנה"]);
    expect(screen.text()).not.toContain("ניתנה");
    expect(buttons(screen)).toHaveLength(1);
  });

  it("shows a locked appointment with no control", async () => {
    serve([appointment(PAST)], { [PAST]: entry(true, true, true) });
    const screen = mount(await Page());
    expect(screen.text()).toContain("ההקלטה הועלתה, ולא ניתן לבטל את ההסכמה.");
    expect(buttons(screen)).toEqual([]);
  });

  it("says there are no appointments", async () => {
    serve([]);
    expect(mount(await Page()).text()).toContain("אין לך פגישות שנקבעו.");
  });

  it.each(["/appointments", "/consents"])("shows a fixed message when %s cannot be loaded", async (path) => {
    fetchMock.mockImplementation(async (url: string) =>
      url.endsWith(path) ? jsonResponse({ detail: "RAW-BODY" }, 500) : jsonResponse(url === APPOINTMENTS ? [] : {}),
    );
    const screen = mount(await Page());
    expect(screen.text()).toContain("לא הצלחנו לטעון את ההסכמה");
    expect(screen.text()).not.toContain("RAW-BODY");
  });

  it.each([
    [500, "ההסכמה לא נשמרה. נסו שוב."],
    [409, "ההסכמה לא שונתה: ההקלטה כבר הועלתה, או שהמצב השתנה."],
  ])("shows a fixed message when saving fails (%i)", async (status, message) => {
    const screen = mount(await Page());
    fetchMock.mockImplementation(async () => jsonResponse({ detail: "RAW-BODY" }, status));
    screen.click(GRANT);
    screen.click(CONFIRM_GIVE);
    await settle();
    expect(screen.text()).toContain(message);
    expect(screen.text()).not.toContain("RAW-BODY");
  });
});

describe("the collapsed rows", () => {
  const FUTURE_NAME = /^פרטי ההסכמה: .*5 בינואר/;

  it("starts with every row closed, each toggle a named button that controls its own region", async () => {
    serve([appointment(PAST), appointment(FUTURE)]);
    const screen = mount(await Page());
    const rows = toggles(screen);
    expect(rows).toHaveLength(2);
    for (const toggle of rows) {
      expect(toggle.props["aria-expanded"]).toBe(false);
      const region = screen.nodes().find((n) => n.props.id === toggle.props["aria-controls"])!;
      expect(region.props.hidden).toBe(true);
    }
    expect(rows[0].props["aria-label"]).toMatch(FUTURE_NAME);
    expect(rows[0].props.title).toBe(rows[0].props["aria-label"]);
    expect(rows[1].props["aria-label"]).toMatch(/^פרטי ההסכמה: .*1 בדצמבר/);
    expect(new Set(rows.map((n) => n.props["aria-controls"])).size).toBe(2);
  });

  it("opens and closes one row only, and flips aria-expanded", async () => {
    serve([appointment(PAST), appointment(FUTURE)]);
    const screen = mount(await Page());
    screen.click(FUTURE_NAME);
    expect(toggles(screen).map((n) => n.props["aria-expanded"])).toEqual([true, false]);
    screen.click(FUTURE_NAME);
    expect(toggles(screen).map((n) => n.props["aria-expanded"])).toEqual([false, false]);
  });

  it("shows two marks with short labels in the closed row, and no word for the state", async () => {
    serve([appointment(PAST)], { [PAST]: entry(true, false) });
    const screen = mount(await Page());
    expect(marks(screen).slice(0, 2)).toEqual(["ההסכמה שלך: ניתנה", "הסכמת המטפל/ת: לא ניתנה"]);
    const text = screen.text();
    expect(text).toContain("את/ה");
    expect(text).toContain("מטפל/ת");
    expect(text).not.toMatch(/ניתנה/);
  });

  it.each([
    [true, true],
    [true, false],
    [false, true],
    [false, false],
  ])("names the marks for patient %s, therapist %s", async (mine, theirs) => {
    serve([appointment(PAST)], { [PAST]: entry(mine, theirs) });
    const screen = mount(await Page());
    const word = (given: boolean) => (given ? "ניתנה" : "לא ניתנה");
    expect(marks(screen).slice(0, 2)).toEqual([`ההסכמה שלך: ${word(mine)}`, `הסכמת המטפל/ת: ${word(theirs)}`]);
  });

  it("keeps the row open after a consent is saved (the state belongs to the row, not to the data)", async () => {
    serve([appointment(PAST)], { [PAST]: entry(false, true) });
    const screen = mount(await Page());
    screen.click(/^פרטי ההסכמה/);
    screen.click(GRANT);
    screen.click(CONFIRM_GIVE);
    await settle();
    expect(refresh).toHaveBeenCalledOnce();
    expect(toggles(screen)[0].props["aria-expanded"]).toBe(true);
  });

  it("is made of tokens and a chevron that turns, and the closed row is one flex line", () => {
    const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
    expect(read("../../../components/ChevronToggle.module.css")).toMatch(/\.toggle\[aria-expanded="true"\] \.chevron\s*\{\s*transform: rotate\(180deg\)/);
    expect(read("../../../components/ChevronToggle.module.css")).toMatch(/prefers-reduced-motion: reduce\)\s*\{\s*\.chevron\s*\{\s*transition: none/);
    expect(read("../../../components/ChevronToggle.module.css")).toContain("min-inline-size: var(--tap)");
    expect(read("../../../components/ConsentMark.module.css")).not.toMatch(/#[0-9a-f]{3,6}\b/i);
    expect(read("./consent.module.css")).toMatch(/\.row \{\s*display: flex/);
  });
});

describe("the consent actions", () => {
  it("a therapist's session cannot use the patient's action", async () => {
    token = therapistToken;
    await expect(setPatientConsentAction(PAST, true)).rejects.toMatchObject({ url: "/login" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("a patient's session cannot use the therapist's action", async () => {
    await expect(setTherapistConsentAction("patient-1", PAST, true)).rejects.toMatchObject({ url: "/login" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    ["../x", true],
    [PAST, "yes"],
  ])("the patient's action refuses %j / %j without calling the service", async (slotId, give) => {
    expect((await setPatientConsentAction(slotId, give as boolean)).ok).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    ["../x", PAST, true],
    ["patient-1", "../x", true],
    ["patient-1", PAST, "yes"],
  ])("the therapist's action refuses %j / %j / %j without calling the service", async (patientId, slotId, give) => {
    token = therapistToken;
    expect((await setTherapistConsentAction(patientId, slotId, give as boolean)).ok).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
