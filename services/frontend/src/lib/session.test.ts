import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { Redirect, TEST_ENV, TEST_TOKEN_SETTINGS } from "../test/env";
import { ApiError } from "./api/client";
import { signToken } from "./tokens";

let cookie: string | undefined;

vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => (cookie === undefined ? undefined : { value: cookie }) }),
}));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw new Redirect(url);
  },
}));

const { requireSession, withSession } = await import("./session");

const PATIENT = signToken(
  { role: "patient", therapistId: "therapist-demo", patientId: "p-1", displayName: "נועה דמו", previousLoginAt: null },
  TEST_TOKEN_SETTINGS,
);

beforeEach(() => {
  cookie = undefined;
  for (const [key, value] of Object.entries(TEST_ENV)) vi.stubEnv(key, value);
});

afterEach(() => vi.unstubAllEnvs());

describe("requireSession", () => {
  it("returns the session of the right role", async () => {
    cookie = PATIENT;
    await expect(requireSession("patient")).resolves.toMatchObject({ role: "patient", patientId: "p-1", displayName: "נועה דמו" });
  });

  it("sends a user with no session or the other role to /login", async () => {
    await expect(requireSession("patient")).rejects.toEqual(new Redirect("/login"));
    cookie = PATIENT;
    await expect(requireSession("therapist")).rejects.toEqual(new Redirect("/login"));
  });
});

describe("withSession", () => {
  it("passes the user's token to the work", async () => {
    cookie = PATIENT;
    await expect(withSession("patient", async (session) => session.token)).resolves.toBe(PATIENT);
  });

  // M4.1: a 401 from a service returns the user to /login.
  it("returns the user to /login when a service answers 401", async () => {
    cookie = PATIENT;
    const work = async () => {
      throw new ApiError("unauthorized", "records GET: HTTP 401", 401);
    };
    await expect(withSession("patient", work)).rejects.toEqual(new Redirect("/login?error=expired"));
  });

  it("lets other errors reach the error screen", async () => {
    cookie = PATIENT;
    const work = async () => {
      throw new ApiError("forbidden", "records GET: HTTP 403", 403);
    };
    await expect(withSession("patient", work)).rejects.toBeInstanceOf(ApiError);
  });
});
