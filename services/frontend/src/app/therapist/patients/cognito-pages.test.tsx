// The patient screens by AUTH_MODE: the login card and the add button are in cognito mode only.
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { signToken } from "../../../lib/tokens";
import { COGNITO_ENV, makePoolKey, poolClaims } from "../../../test/cognito";
import { jsonResponse, Redirect, TEST_ENV, TEST_TOKEN_SETTINGS } from "../../../test/env";

const key = makePoolKey("cognito-pages-key");
let token = "";
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => ({ name: "session", value: token }) }) }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: () => {} }),
  redirect: (url: string) => {
    throw new Redirect(url);
  },
}));
const readUsers = vi.fn();
vi.mock("../../../lib/dev-users", async (original) => ({ ...(await original<object>()), readUsers }));

const PatientPage = (await import("./[id]/page")).default;
const ListPage = (await import("./page")).default;
const patientPage = async () => renderToStaticMarkup(await PatientPage({ params: Promise.resolve({ id: "patient-1" }) }));
const listPage = async () => renderToStaticMarkup(await ListPage());

const PATIENT = { patient_id: "patient-1", display_name: "נועה דמו", gender: "female", treatment_approaches: [], focus_topics: [], index_event: null };
let login: () => Response;
let urls: string[];

function useMode(env: Record<string, string>, session: string) {
  for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
  token = session;
}
const cognito = () => useMode(COGNITO_ENV, key.token(poolClaims("therapist")));
const dev = () => useMode(TEST_ENV, signToken({ role: "therapist", therapistId: "therapist-demo", displayName: "דנה דמו" }, TEST_TOKEN_SETTINGS));

beforeEach(() => {
  urls = [];
  login = () => jsonResponse({ status: "active", username: "p-k7m2qx" });
  vi.stubGlobal("fetch", async (url: string) => {
    urls.push(url);
    if (url.endsWith("/jwks.json")) return jsonResponse({ keys: [key.jwk] });
    if (url.endsWith("/login")) return login();
    if (url.endsWith("/brief")) return jsonResponse({}, 404);
    if (url.endsWith("/slots") || url.endsWith("/notes")) return jsonResponse([]);
    if (url.endsWith("/consents")) return jsonResponse({});
    return jsonResponse(url.endsWith("/patients") ? [PATIENT] : PATIENT);
  });
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("cognito mode", () => {
  beforeEach(cognito);

  it("the patient page shows the login card", async () => {
    const html = await patientPage();
    expect(html).toContain("כניסה למערכת");
    expect(html).toContain("p-k7m2qx");
    expect(html).toContain("איפוס כניסה");
  });

  it("a login status that cannot be read leaves the rest of the page", async () => {
    login = () => jsonResponse({ detail: "RAW-BODY" }, 503);
    const html = await patientPage();
    expect(html).toContain("לא הצלחנו לטעון את מצב הכניסה");
    expect(html).toContain("פגישות וסיכומים");
    expect(html).not.toContain("RAW-BODY");
  });

  it("a 401 for the login sends the user to /login", async () => {
    login = () => jsonResponse({}, 401);
    await expect(patientPage()).rejects.toMatchObject({ url: "/login?error=expired" });
  });

  it("the list offers to add a patient", async () => {
    expect(await listPage()).toContain("הוספת מטופל/ת");
  });

  it("never reads the dev users file", async () => {
    await patientPage();
    await listPage();
    expect(readUsers).not.toHaveBeenCalled();
  });
});

describe("dev mode", () => {
  beforeEach(dev);

  it("has no login card, no add button, and asks for no login", async () => {
    expect(await patientPage()).not.toContain("כניסה למערכת");
    expect(await listPage()).not.toContain("הוספת מטופל/ת");
    expect(urls.filter((url) => url.includes("/login"))).toEqual([]);
  });
});
