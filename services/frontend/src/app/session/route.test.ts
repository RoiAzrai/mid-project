// The check the chat makes of whose session this is: a status, and nothing about the user.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { SESSION_OWNER_HEADER } from "../../lib/routes";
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

const ask = (owner?: string) => GET(new Request("http://localhost/session", { headers: owner === undefined ? {} : { [SESSION_OWNER_HEADER]: owner } }));

describe("GET /session", () => {
  it.each([
    ["the therapist of the conversation", () => signToken(therapist, TEST_TOKEN_SETTINGS), "therapist-demo", 204],
    ["another therapist", () => signToken(therapist, TEST_TOKEN_SETTINGS), "therapist-other", 403],
    ["a therapist who names no owner", () => signToken(therapist, TEST_TOKEN_SETTINGS), undefined, 403],
    ["an id that had to be encoded", () => signToken({ ...therapist, therapistId: "מטפלת-1" }, TEST_TOKEN_SETTINGS), encodeURIComponent("מטפלת-1"), 204],
    ["no cookie", () => undefined, "therapist-demo", 401],
    ["an expired session", () => signToken(therapist, TEST_TOKEN_SETTINGS, Date.now() - 24 * 60 * 60_000), "therapist-demo", 401],
    ["a patient", () => signToken({ role: "patient", patientId: "patient-1", therapistId: "therapist-demo", displayName: "נועה דמו" }, TEST_TOKEN_SETTINGS), "therapist-demo", 401],
  ])("answers %s with its status, no body, no identity and no caching", async (_, cookie, owner, status) => {
    token = cookie();
    const response = await ask(owner);
    expect(response.status).toBe(status);
    expect(await response.text()).toBe("");
    expect([...response.headers]).toEqual([["cache-control", "no-store"]]);
  });
});
