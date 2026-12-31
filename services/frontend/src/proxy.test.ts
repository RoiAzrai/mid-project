import { unstable_doesMiddlewareMatch as covers } from "next/experimental/testing/server";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { config, proxy } from "./proxy";
import { signToken } from "./lib/tokens";
import { TEST_ENV, TEST_TOKEN_SETTINGS } from "./test/env";

const THERAPIST = signToken(
  { role: "therapist", therapistId: "therapist-demo", displayName: "ד״ר דנה דמו", previousLoginAt: null },
  TEST_TOKEN_SETTINGS,
);
const PATIENT = signToken(
  { role: "patient", therapistId: "therapist-demo", patientId: "p-1", displayName: "נועה דמו", previousLoginAt: null },
  TEST_TOKEN_SETTINGS,
);

function visit(path: string, token?: string) {
  const headers = token ? { cookie: `tb_session=${token}` } : undefined;
  return proxy(new NextRequest(`http://localhost:3000${path}`, { headers }));
}

async function location(response: Promise<Response>): Promise<string | null> {
  const target = (await response).headers.get("location");
  return target ? new URL(target).pathname : null;
}

beforeEach(() => {
  for (const [key, value] of Object.entries(TEST_ENV)) vi.stubEnv(key, value);
});

afterEach(() => vi.unstubAllEnvs());

describe("proxy: screens by role (permissions themselves are enforced by the services)", () => {
  it("lets a therapist open therapist screens", async () => {
    expect(await location(visit("/therapist/schedule", THERAPIST))).toBeNull();
  });

  it("lets a patient open patient screens", async () => {
    expect(await location(visit("/patient/booking", PATIENT))).toBeNull();
  });

  // Named permission tests.
  it("sends a visitor with no session to /login", async () => {
    expect(await location(visit("/therapist/schedule"))).toBe("/login");
    expect(await location(visit("/patient/booking"))).toBe("/login");
  });

  it("sends a patient away from therapist screens", async () => {
    expect(await location(visit("/therapist/patients", PATIENT))).toBe("/patient");
    expect(await location(visit("/therapist", PATIENT))).toBe("/patient");
  });

  it("sends a therapist away from patient screens", async () => {
    expect(await location(visit("/patient/notes", THERAPIST))).toBe("/therapist");
    expect(await location(visit("/patient", THERAPIST))).toBe("/therapist");
  });

  it("lets each role open its own home", async () => {
    expect(await location(visit("/therapist", THERAPIST))).toBeNull();
    expect(await location(visit("/patient", PATIENT))).toBeNull();
  });

  // S1: "/" has no screen of its own.
  it("sends / to /login with no session, and to the role's home with one", async () => {
    expect(await location(visit("/"))).toBe("/login");
    expect(await location(visit("/", THERAPIST))).toBe("/therapist");
    expect(await location(visit("/", PATIENT))).toBe("/patient");
  });

  it("sends / with a tampered session to /login", async () => {
    expect(await location(visit("/", `${PATIENT.slice(0, -3)}abc`))).toBe("/login");
  });

  it("sends a tampered session to /login", async () => {
    const [header, , signature] = PATIENT.split(".");
    const claims = JSON.parse(Buffer.from(PATIENT.split(".")[1], "base64url").toString());
    const forged = Buffer.from(JSON.stringify({ ...claims, "cognito:groups": ["therapist"] })).toString("base64url");
    expect(await location(visit("/therapist/schedule", `${header}.${forged}.${signature}`))).toBe("/login");
  });

  it("sends a token signed with another secret to /login", async () => {
    const other = signToken({ role: "therapist", therapistId: "x", displayName: "x", previousLoginAt: null }, { ...TEST_TOKEN_SETTINGS, secret: "o".repeat(32) });
    expect(await location(visit("/therapist/schedule", other))).toBe("/login");
  });

  // The chat asks it who is still logged in: turned away to /login, it would answer 200 and never 401.
  it("test_the_session_check_is_outside_the_proxy", async () => {
    expect(covers({ config, url: "/therapist/assistant" })).toBe(true);
    expect(covers({ config, url: "/session" })).toBe(false);
    expect(await location(visit("/session"))).toBeNull();
  });

  it("does not treat /patients-like paths as the patient area", async () => {
    expect(await location(visit("/patientsfoo"))).toBeNull();
  });
});
