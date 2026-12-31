// AUTH_MODE=cognito in the places that read the session: the proxy, the layouts and GET /session.
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { COGNITO_ENV, makePoolKey, poolClaims } from "../test/cognito";
import { Redirect, TEST_TOKEN_SETTINGS, jsonResponse } from "../test/env";
import { SESSION_OWNER_HEADER } from "./routes";
import { signToken } from "./tokens";

let cookie: string | undefined;
let cookieName: string;
vi.mock("next/headers", () => ({ cookies: async () => ({ get: (name: string) => (cookie && name === cookieName ? { value: cookie } : undefined) }) }));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw new Redirect(url);
  },
}));

const { proxy } = await import("../proxy");
const { requireSession } = await import("./session");
const { GET } = await import("../app/session/route");
const { nextSessionAction } = await import("../app/therapist/reminder-actions");

const key = makePoolKey("key-1");
const fetchMock = vi.fn<typeof fetch>();
const visit = (path: string) => proxy(new NextRequest(`https://site.test${path}`, { headers: cookie ? { cookie: `${cookieName}=${cookie}` } : {} }));
const place = async (path: string) => {
  const target = (await visit(path)).headers.get("location");
  return target && new URL(target).pathname;
};
const ask = () => GET(new Request("https://site.test/session", { headers: { [SESSION_OWNER_HEADER]: "therapist-demo" } }));

beforeEach(() => {
  cookie = undefined;
  cookieName = "__Host-tb_session";
  for (const [name, value] of Object.entries(COGNITO_ENV)) vi.stubEnv(name, value);
  vi.stubGlobal("fetch", fetchMock);
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

// First in the file, while no keys were ever read.
describe("before the pool's keys could be read", () => {
  beforeEach(() => {
    fetchMock.mockRejectedValue(new Error("down"));
    cookie = key.token(poolClaims("therapist"));
  });

  // Named: a token that cannot be checked opens nothing.
  it("test_no_screen_opens_when_the_token_cannot_be_checked", async () => {
    expect(await place("/therapist")).toBe("/login");
    expect(await place("/")).toBe("/login");
    await expect(requireSession("therapist")).rejects.toThrow(/keys are not available/);
  });

  it("GET /session answers 503, which does not say that the session is over", async () => {
    const response = await ask();
    expect(response.status).toBe(503);
    expect(await response.text()).toBe("");
  });

  it("the reminder reports a failure and does not throw", async () => {
    expect(await nextSessionAction()).toEqual({ ok: false });
  });
});

describe("with the pool's keys", () => {
  beforeEach(() => void fetchMock.mockImplementation(async () => jsonResponse({ keys: [key.jwk] })));

  it("each role gets its own screens", async () => {
    cookie = key.token(poolClaims("therapist"));
    expect(await place("/therapist")).toBeNull();
    expect(await place("/patient")).toBe("/therapist");
    expect(await requireSession("therapist")).toMatchObject({ therapistId: "therapist-demo" });
    expect((await ask()).status).toBe(204);
    cookie = key.token(poolClaims("patient"));
    expect(await place("/patient")).toBeNull();
    expect(await place("/therapist")).toBe("/patient");
    expect((await ask()).status).toBe(401);
  });

  // Named: another site under the same parent domain can write this name, but never the one with the prefix.
  it("test_a_session_cookie_without_the_prefix_is_ignored", async () => {
    cookie = key.token(poolClaims("therapist"));
    cookieName = "tb_session";
    expect(await place("/therapist")).toBe("/login");
    expect((await ask()).status).toBe(401);
    expect(await nextSessionAction()).toEqual({ ok: true, session: null });
    await expect(requireSession("therapist")).rejects.toEqual(new Redirect("/login"));
  });

  // Named: the dev secret is still set at activation (decision D), and must open nothing.
  it("test_a_dev_token_is_no_session_in_cognito_mode", async () => {
    const settings = { ...TEST_TOKEN_SETTINGS, issuer: COGNITO_ENV.AUTH_ISSUER, audience: COGNITO_ENV.AUTH_AUDIENCE };
    cookie = signToken({ role: "therapist", therapistId: "therapist-demo", displayName: "דנה", previousLoginAt: null }, settings);
    expect(await place("/therapist")).toBe("/login");
    expect((await ask()).status).toBe(401);
  });
});
