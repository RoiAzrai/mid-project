import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { verifyToken } from "../../lib/tokens";
import { jsonResponse, Redirect, TEST_ENV, TEST_TOKEN_SETTINGS } from "../../test/env";

type Cookie = { name: string; value: string; [option: string]: unknown };
const jar = new Map<string, Cookie>();

vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => jar.get(name),
    set: (cookie: Cookie) => jar.set(cookie.name, cookie),
    delete: (name: string) => jar.delete(name),
  }),
}));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw new Redirect(url);
  },
}));

const { loginPatient, loginTherapist, logout } = await import("./actions");

function form(fields: Record<string, string>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) data.set(key, value);
  return data;
}

async function redirectOf(action: Promise<unknown>): Promise<string> {
  const error = await action.then(
    () => new Error("no redirect"),
    (reason: unknown) => reason,
  );
  if (!(error instanceof Redirect)) throw error;
  return error.url;
}

const PATIENTS = [
  {
    patient_id: "p-1",
    display_name: "מטופל בדוי",
    treatment_approaches: [],
    focus_topics: [],
    index_event: null,
    consent: { patient: { granted: false, updated_at: null }, therapist: { granted: false, updated_at: null } },
  },
];

beforeEach(() => {
  jar.clear();
  for (const [key, value] of Object.entries(TEST_ENV)) vi.stubEnv(key, value);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("loginTherapist", () => {
  it("sets the session cookie with the contract flags and opens the schedule", async () => {
    expect(await redirectOf(loginTherapist(form({ therapist_id: "therapist-demo" })))).toBe("/therapist/schedule");
    const cookie = jar.get("tb_session")!;
    expect(cookie).toMatchObject({ httpOnly: true, sameSite: "lax", path: "/", maxAge: 3600, secure: false });
    expect(verifyToken(cookie.value, TEST_TOKEN_SETTINGS)).toMatchObject({
      role: "therapist",
      therapistId: "therapist-demo",
    });
  });

  it("sets the Secure flag when COOKIE_SECURE=true", async () => {
    vi.stubEnv("COOKIE_SECURE", "true");
    await redirectOf(loginTherapist(form({ therapist_id: "therapist-demo" })));
    expect(jar.get("tb_session")).toMatchObject({ secure: true });
  });

  it("refuses an invalid therapist id and sets no cookie", async () => {
    expect(await redirectOf(loginTherapist(form({ therapist_id: "bad id" })))).toBe("/login?error=invalid-id");
    expect(jar.size).toBe(0);
  });
});

describe("loginPatient", () => {
  it("signs in a patient from the therapist's list, after asking records-service with a therapist token", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(PATIENTS));
    vi.stubGlobal("fetch", fetchMock);

    const url = await redirectOf(loginPatient(form({ therapist_id: "therapist-demo", patient_id: "p-1" })));

    expect(url).toBe("/patient/booking");
    const [requested, init] = fetchMock.mock.calls[0];
    expect(requested).toBe("http://records.test:8002/patients");
    const lookupToken = (init.headers as Record<string, string>).Authorization.replace("Bearer ", "");
    expect(verifyToken(lookupToken, TEST_TOKEN_SETTINGS)).toMatchObject({ role: "therapist" });
    expect(verifyToken(jar.get("tb_session")!.value, TEST_TOKEN_SETTINGS)).toMatchObject({
      role: "patient",
      patientId: "p-1",
      therapistId: "therapist-demo",
    });
  });

  // Named permission test (M4.1 "Patient list"): a patient id not in the therapist's list cannot be signed.
  it("cannot sign a patient id that is not in the therapist's list", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(jsonResponse(PATIENTS)));

    const url = await redirectOf(loginPatient(form({ therapist_id: "therapist-demo", patient_id: "p-other" })));

    expect(url).toBe("/login?error=patient-not-in-list");
    expect(jar.size).toBe(0);
  });

  it("shows the service error and sets no cookie when records-service fails", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(jsonResponse({ detail: "x" }, 503)));

    const url = await redirectOf(loginPatient(form({ therapist_id: "therapist-demo", patient_id: "p-1" })));

    expect(url).toBe("/login?error=failed");
    expect(jar.size).toBe(0);
  });
});

describe("logout", () => {
  it("clears the session cookie and returns to the login screen", async () => {
    jar.set("tb_session", { name: "tb_session", value: "anything" });
    expect(await redirectOf(logout())).toBe("/login");
    expect(jar.has("tb_session")).toBe(false);
  });
});
