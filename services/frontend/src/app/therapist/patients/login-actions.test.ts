// Adding a patient and their login (AUTH_MODE=cognito only). Fake services: no network.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { signToken } from "../../../lib/tokens";
import { COGNITO_ENV, makePoolKey, poolClaims } from "../../../test/cognito";
import { jsonResponse, Redirect, TEST_ENV, TEST_TOKEN_SETTINGS } from "../../../test/env";

const key = makePoolKey("login-actions-key");
let token = "";
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => ({ name: "session", value: token }) }) }));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw new Redirect(url);
  },
}));

const { addPatientAction, createLoginAction, resetLoginAction } = await import("./login-actions");

const PASSWORD = "Kq7m-2xPt-9hvR";
const LOGIN = { username: "p-k7m2qx", temporary_password: PASSWORD };
const SHOWN = { username: "p-k7m2qx", password: PASSWORD };
const PATIENT = { patient_id: "patient-9", display_name: "נועה דמו", gender: "female", treatment_approaches: [], focus_topics: [], index_event: null };

type Answer = Response | Error;
let answers: Record<string, Answer>;
let calls: { url: string; method: string; body: unknown; auth: string }[];
const logged: unknown[] = [];

beforeEach(() => {
  for (const [name, value] of Object.entries(COGNITO_ENV)) vi.stubEnv(name, value);
  token = key.token(poolClaims("therapist"));
  answers = {};
  calls = [];
  logged.length = 0;
  for (const level of ["log", "info", "warn", "error", "debug"] as const) vi.spyOn(console, level).mockImplementation((...line) => void logged.push(...line));
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    if (url.endsWith("/jwks.json")) return jsonResponse({ keys: [key.jwk] });
    const path = `${init.method} ${url.replace("http://records.test:8002", "")}`;
    calls.push({ url, method: init.method!, body: init.body && JSON.parse(String(init.body)), auth: new Headers(init.headers).get("authorization")! });
    const answer = answers[path];
    if (!answer) throw new Error(`unexpected call ${path}`);
    if (answer instanceof Error) throw answer;
    return answer;
  });
});
afterEach(() => {
  expect(JSON.stringify(logged)).not.toContain(PASSWORD); // in every test of this file
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const CREATE = "POST /patients/patient-9/login";
const RESET = "POST /patients/patient-9/login/reset";

describe("adding a patient", () => {
  const input = { name: "  נועה דמו ", gender: "female" };

  it("creates the record, then the login, with the therapist's own token and no ids", async () => {
    answers = { "POST /patients": jsonResponse(PATIENT, 201), [CREATE]: jsonResponse(LOGIN, 201) };
    expect(await addPatientAction(input)).toEqual({ ok: true, patientId: "patient-9", login: SHOWN });
    expect(calls.map((call) => call.auth)).toEqual([`Bearer ${token}`, `Bearer ${token}`]);
    expect(calls[0].body).toEqual({ display_name: "נועה דמו", gender: "female", treatment_approaches: [], focus_topics: [], index_event: null });
    expect(calls[1].body).toBeUndefined();
  });

  it.each([
    ["a 503", () => jsonResponse({ detail: "RAW" }, 503)],
    ["a 409", () => jsonResponse({ detail: "RAW" }, 409)],
    ["no connection", () => new TypeError("fetch failed")],
  ])("keeps the patient when creating the login fails with %s", async (_, answer) => {
    answers = { "POST /patients": jsonResponse(PATIENT, 201), [CREATE]: answer() };
    expect(await addPatientAction(input)).toEqual({ ok: true, patientId: "patient-9", login: null });
  });

  it("makes no login when the record was not created", async () => {
    answers = { "POST /patients": jsonResponse({ detail: "RAW" }, 500) };
    const result = await addPatientAction(input);
    expect(result).toEqual({ ok: false, message: expect.stringMatching(/^[^A-Z]+$/) });
    expect(calls).toHaveLength(1);
  });

  it("after a lost answer says to check the list first: the patient may have been added", async () => {
    answers = { "POST /patients": new TypeError("fetch failed") };
    expect(await addPatientAction(input)).toEqual({ ok: false, message: expect.stringContaining("בדקו ברשימה") });
  });

  it.each([
    [{ name: "   ", gender: "female" }],
    [{ name: "x".repeat(201), gender: "male" }],
    [{ name: "נועה", gender: "" }],
    [{ name: "נועה", gender: "other" }],
    [{ name: 5, gender: "male" }],
    [undefined],
  ])("sends nothing for %j", async (bad) => {
    expect((await addPatientAction(bad as never)).ok).toBe(false);
    expect(calls).toEqual([]);
  });
});

describe("creating and resetting a login", () => {
  it.each([
    [createLoginAction, CREATE, 201],
    [resetLoginAction, RESET, 200],
  ])("returns the username and the temporary password", async (action, path, status) => {
    answers = { [path]: jsonResponse(LOGIN, status) };
    expect(await action("patient-9")).toEqual({ ok: true, login: SHOWN });
    expect(calls).toHaveLength(1);
  });

  it.each([403, 404, 409, 422, 500, 503])("%i: a fixed Hebrew message, never the service's body", async (status) => {
    for (const [action, path] of [[createLoginAction, CREATE], [resetLoginAction, RESET]] as const) {
      answers = { [path]: jsonResponse({ detail: "RAW-BODY" }, status) };
      expect(await action("patient-9")).toEqual({ ok: false, message: expect.stringMatching(/^[^A-Z]+$/) });
    }
  });

  it("a failed reset says that the old password may already be off", async () => {
    answers = { [RESET]: jsonResponse({}, 503) };
    expect(await resetLoginAction("patient-9")).toEqual({ ok: false, message: expect.stringContaining("ייתכן שהסיסמה הקודמת כבר אינה פועלת") });
  });

  it("401 sends the therapist to /login", async () => {
    answers = { [RESET]: jsonResponse({}, 401) };
    await expect(resetLoginAction("patient-9")).rejects.toMatchObject({ url: "/login?error=expired" });
  });

  it("refuses an id that is not an id, before any call", async () => {
    for (const action of [createLoginAction, resetLoginAction]) expect((await action("../x")).ok).toBe(false);
    expect(calls).toEqual([]);
  });
});

describe("who may call the actions", () => {
  const all = () => [addPatientAction({ name: "נועה", gender: "female" }), createLoginAction("patient-9"), resetLoginAction("patient-9")];

  it("a patient's session is sent to /login and nothing is called", async () => {
    token = key.token(poolClaims("patient"));
    for (const result of await Promise.allSettled(all())) expect(result).toMatchObject({ status: "rejected", reason: { url: "/login" } });
    expect(calls).toEqual([]);
  });

  it("dev mode refuses all three and calls nothing", async () => {
    for (const [name, value] of Object.entries(TEST_ENV)) vi.stubEnv(name, value);
    token = signToken({ role: "therapist", therapistId: "therapist-demo", displayName: "דנה דמו" }, TEST_TOKEN_SETTINGS);
    for (const result of await Promise.all(all())) expect(result.ok).toBe(false);
    expect(calls).toEqual([]);
  });
});
