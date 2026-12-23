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

function location(response: Response): string | null {
  const target = response.headers.get("location");
  return target ? new URL(target).pathname : null;
}

beforeEach(() => {
  for (const [key, value] of Object.entries(TEST_ENV)) vi.stubEnv(key, value);
});

afterEach(() => vi.unstubAllEnvs());

describe("proxy: screens by role (permissions themselves are enforced by the services)", () => {
  it("lets a therapist open therapist screens", () => {
    expect(location(visit("/therapist/schedule", THERAPIST))).toBeNull();
  });

  it("lets a patient open patient screens", () => {
    expect(location(visit("/patient/booking", PATIENT))).toBeNull();
  });

  // Named permission tests.
  it("sends a visitor with no session to /login", () => {
    expect(location(visit("/therapist/schedule"))).toBe("/login");
    expect(location(visit("/patient/booking"))).toBe("/login");
  });

  it("sends a patient away from therapist screens", () => {
    expect(location(visit("/therapist/patients", PATIENT))).toBe("/patient");
    expect(location(visit("/therapist", PATIENT))).toBe("/patient");
  });

  it("sends a therapist away from patient screens", () => {
    expect(location(visit("/patient/notes", THERAPIST))).toBe("/therapist");
    expect(location(visit("/patient", THERAPIST))).toBe("/therapist");
  });

  it("lets each role open its own home", () => {
    expect(location(visit("/therapist", THERAPIST))).toBeNull();
    expect(location(visit("/patient", PATIENT))).toBeNull();
  });

  // S1: "/" has no screen of its own.
  it("sends / to /login with no session, and to the role's home with one", () => {
    expect(location(visit("/"))).toBe("/login");
    expect(location(visit("/", THERAPIST))).toBe("/therapist");
    expect(location(visit("/", PATIENT))).toBe("/patient");
  });

  it("sends / with a tampered session to /login", () => {
    expect(location(visit("/", `${PATIENT.slice(0, -3)}abc`))).toBe("/login");
  });

  it("sends a tampered session to /login", () => {
    const [header, , signature] = PATIENT.split(".");
    const claims = JSON.parse(Buffer.from(PATIENT.split(".")[1], "base64url").toString());
    const forged = Buffer.from(JSON.stringify({ ...claims, "cognito:groups": ["therapist"] })).toString("base64url");
    expect(location(visit("/therapist/schedule", `${header}.${forged}.${signature}`))).toBe("/login");
  });

  it("sends a token signed with another secret to /login", () => {
    const other = signToken({ role: "therapist", therapistId: "x", displayName: "x", previousLoginAt: null }, { ...TEST_TOKEN_SETTINGS, secret: "o".repeat(32) });
    expect(location(visit("/therapist/schedule", other))).toBe("/login");
  });

  // The chat asks it who is still logged in: turned away to /login, it would answer 200 and never 401.
  it("test_the_session_check_is_outside_the_proxy", () => {
    expect(covers({ config, url: "/therapist/assistant" })).toBe(true);
    expect(covers({ config, url: "/session" })).toBe(false);
    expect(location(visit("/session"))).toBeNull();
  });

  it("does not treat /patients-like paths as the patient area", () => {
    expect(location(visit("/patientsfoo"))).toBeNull();
  });
});
