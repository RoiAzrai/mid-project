// AUTH_MODE=cognito: what the Next server accepts as a session. Local keys and a fake key endpoint only.
import { createHmac } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { COGNITO_ENV, TEST_CLIENT, TEST_POOL, makePoolKey, poolClaims } from "../test/cognito";
import { jsonResponse } from "../test/env";
import { KeysUnavailableError, createKeySource, verifyCognitoToken } from "./cognito-token";
import { loadConfig } from "./config";

const key = makePoolKey("key-1");
const other = makePoolKey("key-2");
const config = loadConfig(COGNITO_ENV);

const fetchKeys = vi.fn<typeof fetch>();
let time: number;
let keys: ReturnType<typeof createKeySource>;
const read = (token: string | undefined) => verifyCognitoToken(token, config, keys);

beforeEach(() => {
  time = Date.now();
  fetchKeys.mockReset();
  fetchKeys.mockImplementation(async () => jsonResponse({ keys: [key.jwk] }));
  keys = createKeySource({ fetch: fetchKeys, now: () => time });
});

describe("a Cognito ID token as a session", () => {
  it("reads a therapist, whose id is custom:therapist_id and never sub", async () => {
    const claims = poolClaims("therapist");
    const token = key.token(claims);
    expect(await read(token)).toEqual({
      role: "therapist",
      therapistId: "therapist-demo",
      displayName: "ד״ר דנה דמו",
      token,
      expiresAt: claims.exp,
    });
  });

  it("reads a patient, with both ids and the therapist's name", async () => {
    expect(await read(key.token(poolClaims("patient")))).toMatchObject({
      role: "patient",
      therapistId: "therapist-demo",
      patientId: "patient-1",
      displayName: "נועה דמו",
      therapistName: "ד״ר דנה דמו",
    });
  });

  // Decision B: unknown, which is not the same as a first login (null).
  it("has no previous login time, whatever the token says", async () => {
    const session = await read(key.token(poolClaims("therapist", { "custom:previous_login_at": "2026-12-03T08:30:00Z" })));
    expect(session).not.toBeNull();
    expect(session?.previousLoginAt).toBeUndefined();
  });

  it("takes the published keys from the pool", async () => {
    await read(key.token(poolClaims("therapist")));
    expect(fetchKeys.mock.calls[0][0]).toBe(`${TEST_POOL}/.well-known/jwks.json`);
  });
});

describe("refused tokens", () => {
  it.each([
    ["another issuer", { iss: `${TEST_POOL}x` }],
    ["another audience", { aud: "another-client" }],
    ["an access token", { token_use: "access" }],
    ["no token_use", { token_use: undefined }],
    ["an expired token", { exp: Math.floor(Date.now() / 1000) - 1 }],
    ["no expiry", { exp: undefined }],
    ["no sub", { sub: undefined }],
    ["no name", { name: undefined }],
    ["a blank name", { name: "  " }],
    ["no groups", { "cognito:groups": undefined }],
    ["no role", { "cognito:groups": ["staff"] }],
    ["two roles", { "cognito:groups": ["patient", "therapist"] }],
  ])("refuses %s", async (_, changes) => {
    expect(await read(key.token(poolClaims("therapist", changes)))).toBeNull();
  });

  // Named: a therapist is never identified by sub, and never by an empty id.
  it.each([
    ["missing", undefined],
    ["empty", ""],
    ["only spaces", "   "],
    ["only a tab and a new line", "\t\n"],
    ["not text", 7],
  ])("test_a_therapist_whose_therapist_id_is_%s_is_refused", async (_, id) => {
    expect(await read(key.token(poolClaims("therapist", { "custom:therapist_id": id })))).toBeNull();
  });

  it.each(["sub", "custom:patient_id", "custom:therapist_id"])("refuses a patient without %s", async (claim) => {
    for (const value of [undefined, "", " "]) {
      expect(await read(key.token(poolClaims("patient", { [claim]: value })))).toBeNull();
    }
  });

  it("refuses a token signed with a key that is not the pool's", async () => {
    expect(await read(other.token(poolClaims("therapist"), { alg: "RS256", kid: "key-1" }))).toBeNull();
    expect(await read(other.token(poolClaims("therapist")))).toBeNull();
  });

  it("refuses claims that were changed after signing", async () => {
    const [header, , signature] = key.token(poolClaims("patient")).split(".");
    const changed = Buffer.from(JSON.stringify(poolClaims("therapist"))).toString("base64url");
    expect(await read(`${header}.${changed}.${signature}`)).toBeNull();
  });

  // Named: the dev login's algorithm, also keyed with the public key, and an unsigned token.
  it("test_only_rs256_is_accepted", async () => {
    const claims = poolClaims("therapist");
    const body = (alg: string) =>
      [{ alg, kid: "key-1" }, claims].map((part) => Buffer.from(JSON.stringify(part)).toString("base64url")).join(".");
    const hmac = (secret: string) => `${body("HS256")}.${createHmac("sha256", secret).update(body("HS256")).digest("base64url")}`;
    expect(await read(hmac(COGNITO_ENV.DEV_JWT_SECRET))).toBeNull();
    expect(await read(hmac(key.jwk.n as string))).toBeNull();
    expect(await read(`${body("none")}.`)).toBeNull();
    expect(await read(key.token(claims, { alg: "RS512", kid: "key-1" }))).toBeNull();
    expect(await read(key.token(claims, { alg: "RS256" }))).toBeNull();
  });

  it("refuses a missing or malformed token without asking for the keys", async () => {
    for (const token of [undefined, "", "a.b", "a.b.c"]) expect(await read(token)).toBeNull();
    await read(key.token(poolClaims("therapist", { aud: TEST_CLIENT + "x" })));
    expect(fetchKeys).not.toHaveBeenCalled();
  });
});

describe("the pool's keys", () => {
  const valid = () => key.token(poolClaims("therapist"));

  it("are fetched once for many requests, also at the same time", async () => {
    await Promise.all([read(valid()), read(valid()), read(valid())]);
    await read(valid());
    expect(fetchKeys).toHaveBeenCalledTimes(1);
  });

  it("are fetched again when the cache is too old", async () => {
    await read(valid());
    time += config.AUTH_JWKS_CACHE_SECONDS * 1000 + 1;
    await read(valid());
    expect(fetchKeys).toHaveBeenCalledTimes(2);
  });

  it("are fetched again for a key id that is not known, so a rotated key works", async () => {
    await read(valid());
    fetchKeys.mockImplementation(async () => jsonResponse({ keys: [key.jwk, other.jwk] }));
    time += 60_000;
    expect(await read(other.token(poolClaims("therapist")))).not.toBeNull();
  });

  // Anyone can send a cookie with an invented key id.
  it("are not fetched for every invented key id", async () => {
    await read(valid());
    for (let i = 0; i < 20; i++) await read(other.token(poolClaims("therapist"), { alg: "RS256", kid: `made-up-${i}` }));
    expect(fetchKeys).toHaveBeenCalledTimes(1);
  });

  it("stay in use when a later fetch fails", async () => {
    await read(valid());
    fetchKeys.mockRejectedValue(new Error("down"));
    time += config.AUTH_JWKS_CACHE_SECONDS * 1000 + 1;
    expect(await read(valid())).not.toBeNull();
  });

  // Named: not "signed out", and never accepted unchecked.
  it.each([
    ["does not answer", async () => Promise.reject(new Error("down"))],
    ["answers an error", async () => jsonResponse({}, 500)],
    ["answers something else", async () => new Response("<html>")],
    ["answers no usable key", async () => jsonResponse({ keys: [{ kty: "EC", kid: "key-1" }] })],
  ])("test_no_session_is_read_when_the_key_endpoint_%s", async (_, answer) => {
    fetchKeys.mockImplementation(answer as typeof fetch);
    await expect(read(valid())).rejects.toBeInstanceOf(KeysUnavailableError);
    // The next request tries again.
    fetchKeys.mockImplementation(async () => jsonResponse({ keys: [key.jwk] }));
    expect(await read(valid())).not.toBeNull();
  });
});
