// Consent, from both sides: each screen changes only its own. The service picks the side by the
// token's role, so what matters here is whose token and which patient the request carries.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { signToken } from "../../../lib/tokens";
import { jsonResponse, Redirect, TEST_ENV, TEST_TOKEN_SETTINGS } from "../../../test/env";
import { mount, settle } from "../../../test/mini-react";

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
const { ConsentControl } = await import("../../../components/ConsentControl");
const { setPatientConsentAction } = await import("../actions");
const { setTherapistConsentAction } = await import("../../therapist/actions");

const side = (granted: boolean) => ({ granted, updated_at: null });
const consent = (patient: boolean, therapist: boolean) => ({ patient: side(patient), therapist: side(therapist) });
const URL_ = "http://records.test:8002/patients/patient-1/consent";
const GRANT = "אני מסכים/ה להקלטה";
const WITHDRAW = "ביטול ההסכמה שלי";
const CONFIRM = "כן, לבטל את ההסכמה";

let fetchMock: ReturnType<typeof vi.fn>;
const serve = (patient: boolean, therapist: boolean) => fetchMock.mockImplementation(async () => jsonResponse(consent(patient, therapist)));
const puts = () => fetchMock.mock.calls.filter(([, init]) => init.method === "PUT");

beforeEach(() => {
  for (const [key, value] of Object.entries(TEST_ENV)) vi.stubEnv(key, value);
  token = patientToken;
  fetchMock = vi.fn();
  serve(false, false);
  vi.stubGlobal("fetch", fetchMock);
  refresh.mockClear();
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("the patient's consent screen", () => {
  it("reads the session patient's consent, uncached", async () => {
    await Page();
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([URL_]);
    expect(pageModule.dynamic).toBe("force-dynamic");
  });

  // Named: the patient changes only their own consent.
  it.each([true, false])("sends only the choice, with the patient's token (%s)", async (give) => {
    serve(!give, true);
    const screen = mount(await Page());
    screen.click(give ? GRANT : WITHDRAW);
    if (!give) screen.click(CONFIRM);
    await settle();
    const [[url, init]] = puts();
    expect(url).toBe(URL_);
    expect(JSON.parse(init.body)).toEqual({ consent: give });
    expect(init.headers.Authorization).toBe(`Bearer ${patientToken}`);
    expect(refresh).toHaveBeenCalledOnce();
  });

  it("asks before withdrawing, and 'no' sends nothing", async () => {
    serve(true, true);
    const screen = mount(await Page());
    screen.click(WITHDRAW);
    expect(screen.text()).toContain("ההקלטות והתמלולים יימחקו, וסיכומים שלא אושרו יבוטלו.");
    screen.click("לא, להשאיר");
    await settle();
    expect(puts()).toEqual([]);
  });

  it("shows each side's state, and no control over the therapist's", async () => {
    serve(false, true);
    const screen = mount(await Page());
    expect(screen.text()).toContain("ההסכמה שלך: לא ניתנה");
    expect(screen.text()).toContain("הסכמת המטפל/ת: ניתנה");
    expect(screen.nodes().filter((n) => n.type === "button")).toHaveLength(1);
  });

  it("shows a fixed message when consent cannot be loaded", async () => {
    fetchMock.mockImplementation(async () => jsonResponse({ detail: "RAW-BODY" }, 500));
    const screen = mount(await Page());
    expect(screen.text()).toContain("לא הצלחנו לטעון את ההסכמה");
    expect(screen.text()).not.toContain("RAW-BODY");
  });

  it("shows a fixed message when saving fails", async () => {
    const screen = mount(await Page());
    fetchMock.mockImplementation(async () => jsonResponse({ detail: "RAW-BODY" }, 500));
    screen.click(GRANT);
    await settle();
    expect(screen.text()).toContain("ההסכמה לא נשמרה. נסו שוב.");
    expect(screen.text()).not.toContain("RAW-BODY");
  });

  it("a therapist's session cannot use the patient's action", async () => {
    token = therapistToken;
    await expect(setPatientConsentAction(true)).rejects.toMatchObject({ url: "/login" });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("the therapist's consent control", () => {
  const control = (mine: boolean) =>
    mount(<ConsentControl mine={mine} other={false} otherName="הסכמת המטופל/ת" action={setTherapistConsentAction.bind(null, "patient-1")} />);

  // Named: the therapist changes only their own consent.
  it.each([true, false])("sends only the choice, with the therapist's token (%s)", async (give) => {
    token = therapistToken;
    const screen = control(!give);
    screen.click(give ? GRANT : WITHDRAW);
    if (!give) screen.click(CONFIRM);
    await settle();
    const [[url, init]] = puts();
    expect(url).toBe(URL_);
    expect(JSON.parse(init.body)).toEqual({ consent: give });
    expect(init.headers.Authorization).toBe(`Bearer ${therapistToken}`);
  });

  it.each([
    ["../x", true],
    ["patient-1", "yes"],
  ])("refuses %j / %j without calling the service", async (patientId, give) => {
    token = therapistToken;
    const result = await setTherapistConsentAction(patientId, give as boolean);
    expect(result.ok).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("a patient's session cannot use the therapist's action", async () => {
    await expect(setTherapistConsentAction("patient-1", true)).rejects.toMatchObject({ url: "/login" });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
