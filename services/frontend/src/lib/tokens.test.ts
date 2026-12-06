import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";

import { signToken, verifyToken, type TokenSettings } from "./tokens";

const SETTINGS: TokenSettings = {
  issuer: "therabrief-dev",
  audience: "therabrief-dev",
  secret: "s".repeat(32),
  ttlMinutes: 60,
};
const NOW = Date.UTC(2026, 11, 4, 10, 0, 0);
const NOW_S = NOW / 1000;
const THERAPIST = { role: "therapist", therapistId: "therapist-demo" } as const;
const PATIENT = { role: "patient", therapistId: "therapist-demo", patientId: "p-1" } as const;
// What every signed-in session carries (S1).
const THERAPIST_NAMED = { ...THERAPIST, displayName: "ד״ר דנה דמו", previousLoginAt: null } as const;
const PATIENT_NAMED = {
  ...PATIENT,
  displayName: "נועה דמו",
  previousLoginAt: "2026-12-03T08:30:00Z",
  therapistName: "ד״ר דנה דמו",
} as const;

function decode(part: string): Record<string, unknown> {
  return JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
}

// Builds a token by hand, to test what verifyToken refuses.
function forge(header: object, claims: object, secret = SETTINGS.secret): string {
  const body = [header, claims].map((part) => Buffer.from(JSON.stringify(part)).toString("base64url")).join(".");
  return `${body}.${createHmac("sha256", secret).update(body).digest("base64url")}`;
}

describe("signToken (M4.1 dev login contract)", () => {
  it("signs a therapist token with exactly the contract claims", () => {
    const [header, claims] = signToken(THERAPIST, SETTINGS, NOW).split(".");
    expect(decode(header)).toEqual({ alg: "HS256", typ: "JWT" });
    expect(decode(claims)).toEqual({
      iss: "therabrief-dev",
      aud: "therabrief-dev",
      sub: "therapist-demo",
      iat: NOW_S,
      exp: NOW_S + 3600,
      token_use: "id",
      "cognito:groups": ["therapist"],
    });
  });

  it("signs a patient token with sub dev-<patient_id> and both custom ids", () => {
    const claims = decode(signToken(PATIENT, SETTINGS, NOW).split(".")[1]);
    expect(claims).toEqual({
      iss: "therabrief-dev",
      aud: "therabrief-dev",
      sub: "dev-p-1",
      iat: NOW_S,
      exp: NOW_S + 3600,
      token_use: "id",
      "cognito:groups": ["patient"],
      "custom:patient_id": "p-1",
      "custom:therapist_id": "therapist-demo",
    });
  });

  it("adds the name, the previous login and the therapist's name as claims, and nothing else", () => {
    const claims = decode(signToken(PATIENT_NAMED, SETTINGS, NOW).split(".")[1]);
    expect(claims).toMatchObject({
      name: "נועה דמו",
      "custom:previous_login_at": "2026-12-03T08:30:00Z",
      "custom:therapist_name": "ד״ר דנה דמו",
    });
    expect(Object.keys(claims).sort()).toEqual(
      [
        "aud", "cognito:groups", "custom:patient_id", "custom:previous_login_at", "custom:therapist_id",
        "custom:therapist_name", "exp", "iat", "iss", "name", "sub", "token_use",
      ].sort(),
    );
  });

  it("sets exp to iat plus DEV_TOKEN_TTL_MINUTES", () => {
    const claims = decode(signToken(THERAPIST, { ...SETTINGS, ttlMinutes: 5 }, NOW).split(".")[1]);
    expect(claims.exp).toBe(NOW_S + 300);
  });

  it("never puts the secret in the token", () => {
    const token = signToken(PATIENT, SETTINGS, NOW);
    expect(token).not.toContain(SETTINGS.secret);
    expect(Buffer.from(token.replaceAll(".", ""), "base64url").toString("latin1")).not.toContain(SETTINGS.secret);
  });
});

describe("verifyToken", () => {
  it("reads back a therapist session", () => {
    const token = signToken(THERAPIST_NAMED, SETTINGS, NOW);
    expect(verifyToken(token, SETTINGS, NOW)).toEqual({ ...THERAPIST_NAMED, token, expiresAt: NOW_S + 3600 });
  });

  it("reads back a patient session, with the previous login and the therapist's name", () => {
    const token = signToken(PATIENT_NAMED, SETTINGS, NOW);
    expect(verifyToken(token, SETTINGS, NOW)).toEqual({ ...PATIENT_NAMED, token, expiresAt: NOW_S + 3600 });
  });

  // Named: a screen never shows an id as a name, so a cookie with no name is no session.
  it("refuses a token with no display name", () => {
    expect(verifyToken(signToken(THERAPIST, SETTINGS, NOW), SETTINGS, NOW)).toBeNull();
    const base = decode(signToken(THERAPIST_NAMED, SETTINGS, NOW).split(".")[1]);
    expect(verifyToken(forge({ alg: "HS256", typ: "JWT" }, { ...base, name: "" }), SETTINGS, NOW)).toBeNull();
  });

  it("reads a previous login that is not a time as a first login", () => {
    const base = decode(signToken(THERAPIST_NAMED, SETTINGS, NOW).split(".")[1]);
    const token = forge({ alg: "HS256", typ: "JWT" }, { ...base, "custom:previous_login_at": "garbage" });
    expect(verifyToken(token, SETTINGS, NOW)?.previousLoginAt).toBeNull();
  });

  it("refuses a missing or malformed token", () => {
    expect(verifyToken(undefined, SETTINGS, NOW)).toBeNull();
    expect(verifyToken("", SETTINGS, NOW)).toBeNull();
    expect(verifyToken("a.b", SETTINGS, NOW)).toBeNull();
    expect(verifyToken("a.b.c", SETTINGS, NOW)).toBeNull();
  });

  it("refuses a token signed with another secret", () => {
    const token = signToken(THERAPIST, { ...SETTINGS, secret: "x".repeat(32) }, NOW);
    expect(verifyToken(token, SETTINGS, NOW)).toBeNull();
  });

  it("refuses a token whose claims were changed after signing", () => {
    const [header, , signature] = signToken(PATIENT, SETTINGS, NOW).split(".");
    const claims = decode(signToken(PATIENT, SETTINGS, NOW).split(".")[1]);
    const changed = Buffer.from(JSON.stringify({ ...claims, "cognito:groups": ["therapist"] })).toString("base64url");
    expect(verifyToken(`${header}.${changed}.${signature}`, SETTINGS, NOW)).toBeNull();
  });

  it("refuses an expired token", () => {
    const token = signToken(THERAPIST, SETTINGS, NOW);
    expect(verifyToken(token, SETTINGS, NOW + 3600 * 1000)).toBeNull();
  });

  it("refuses alg none", () => {
    const claims = decode(signToken(THERAPIST, SETTINGS, NOW).split(".")[1]);
    const unsigned = [{ alg: "none", typ: "JWT" }, claims]
      .map((part) => Buffer.from(JSON.stringify(part)).toString("base64url"))
      .join(".");
    expect(verifyToken(`${unsigned}.`, SETTINGS, NOW)).toBeNull();
    expect(verifyToken(forge({ alg: "none" }, claims), SETTINGS, NOW)).toBeNull();
  });

  it("refuses a wrong issuer or audience", () => {
    const token = signToken(THERAPIST, SETTINGS, NOW);
    expect(verifyToken(token, { ...SETTINGS, issuer: "other" }, NOW)).toBeNull();
    expect(verifyToken(token, { ...SETTINGS, audience: "other" }, NOW)).toBeNull();
  });

  it("refuses a token with no role, two roles or a patient token without its ids", () => {
    const base = decode(signToken(PATIENT_NAMED, SETTINGS, NOW).split(".")[1]);
    const header = { alg: "HS256", typ: "JWT" };
    expect(verifyToken(forge(header, { ...base, "cognito:groups": [] }), SETTINGS, NOW)).toBeNull();
    expect(
      verifyToken(forge(header, { ...base, "cognito:groups": ["patient", "therapist"] }), SETTINGS, NOW),
    ).toBeNull();
    expect(verifyToken(forge(header, { ...base, "custom:patient_id": "" }), SETTINGS, NOW)).toBeNull();
    expect(verifyToken(forge(header, { ...base, token_use: "access" }), SETTINGS, NOW)).toBeNull();
  });
});
