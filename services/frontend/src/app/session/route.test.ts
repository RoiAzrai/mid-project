// The session check the chat makes after a failed request: a status, and nothing about the user.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { signToken } from "../../lib/tokens";
import { TEST_ENV, TEST_TOKEN_SETTINGS } from "../../test/env";

let token: string | undefined;
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => (token ? { name: "tb_session", value: token } : undefined) }) }));
const { GET } = await import("./route");

const therapist = { role: "therapist", therapistId: "therapist-demo", displayName: "דנה דמו" } as const;

beforeEach(() => {
  for (const [key, value] of Object.entries(TEST_ENV)) vi.stubEnv(key, value);
});
afterEach(() => vi.unstubAllEnvs());

describe("GET /session", () => {
  it.each([
    ["a therapist", () => signToken(therapist, TEST_TOKEN_SETTINGS), 204],
    ["no cookie", () => undefined, 401],
    ["an expired session", () => signToken(therapist, TEST_TOKEN_SETTINGS, Date.now() - 24 * 60 * 60_000), 401],
    ["a patient", () => signToken({ role: "patient", patientId: "patient-1", therapistId: "therapist-demo", displayName: "נועה דמו" }, TEST_TOKEN_SETTINGS), 401],
  ])("answers %s with its status, no body and no caching", async (_, cookie, status) => {
    token = cookie();
    const response = await GET();
    expect(response.status).toBe(status);
    expect(await response.text()).toBe("");
    expect(response.headers.get("Cache-Control")).toBe("no-store");
  });
});
