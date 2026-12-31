// Dev login tokens (M4.1 "Dev login"): HS256 with the shape of a Cognito ID token.
// Only node:crypto here: scripts/seed-local.mjs imports this file directly.
import { createHmac, timingSafeEqual } from "node:crypto";

import type { Config } from "./config";

export type Role = "therapist" | "patient";
export type TherapistIdentity = { role: "therapist"; therapistId: string };
export type PatientIdentity = { role: "patient"; therapistId: string; patientId: string };
export type Identity = TherapistIdentity | PatientIdentity;
/** Shown on screen. Carried in the signed cookie; never a hash, a password or a secret. */
export type Profile = {
  displayName: string;
  /** Null: the first login. Undefined: not known (Cognito does not tell). */
  previousLoginAt?: string | null;
  therapistName?: string;
};
export type Session = Identity & Profile & { token: string; expiresAt: number };

export type TokenSettings = { issuer: string; audience: string; secret: string; ttlMinutes: number };

// The cookie that holds the token. In cognito mode its name has a prefix: sessionCookie() in read-session.ts.
export const SESSION_COOKIE = "tb_session";

const ROLES: Role[] = ["therapist", "patient"];
const HEADER = { alg: "HS256", typ: "JWT" };

export function settingsFrom(config: Config): TokenSettings {
  return {
    issuer: config.AUTH_ISSUER,
    audience: config.AUTH_AUDIENCE,
    secret: config.DEV_JWT_SECRET ?? "",
    ttlMinutes: config.DEV_TOKEN_TTL_MINUTES,
  };
}

function encode(part: object): string {
  return Buffer.from(JSON.stringify(part)).toString("base64url");
}

function signature(body: string, secret: string): Buffer {
  return createHmac("sha256", secret).update(body).digest();
}

/** The profile is optional: a token that only goes to a service (the seed, a patient list) needs none. */
export function signToken(identity: Identity & Partial<Profile>, settings: TokenSettings, nowMs = Date.now()): string {
  const iat = Math.floor(nowMs / 1000);
  const claims: Record<string, unknown> = {
    iss: settings.issuer,
    aud: settings.audience,
    sub: identity.role === "therapist" ? identity.therapistId : `dev-${identity.patientId}`,
    iat,
    exp: iat + settings.ttlMinutes * 60,
    token_use: "id",
    "cognito:groups": [identity.role],
  };
  if (identity.displayName !== undefined) claims.name = identity.displayName;
  if (identity.previousLoginAt) claims["custom:previous_login_at"] = identity.previousLoginAt;
  if (identity.therapistName !== undefined) claims["custom:therapist_name"] = identity.therapistName;
  if (identity.role === "patient") {
    claims["custom:patient_id"] = identity.patientId;
    claims["custom:therapist_id"] = identity.therapistId;
  }
  const body = `${encode(HEADER)}.${encode(claims)}`;
  return `${body}.${signature(body, settings.secret).toString("base64url")}`;
}

export function decodePart(part: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
    return value !== null && typeof value === "object" ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

/** In cognito mode the attributes are typed by a person, so a value of spaces only is no value. */
function filled(value: unknown): string | null {
  return text(value)?.trim() ? (value as string) : null;
}

/** The session in a token, or null if the token is not one this server signed and still valid. */
export function verifyToken(token: string | undefined, settings: TokenSettings, nowMs = Date.now()): Session | null {
  const parts = token?.split(".") ?? [];
  if (parts.length !== 3) return null;
  const [header, payload, signed] = parts;

  if (decodePart(header)?.alg !== "HS256") return null;
  const expected = signature(`${header}.${payload}`, settings.secret);
  const given = Buffer.from(signed, "base64url");
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;

  return sessionFromClaims(decodePart(payload), { ...settings, mode: "dev" }, token!, nowMs);
}

type Expected = { issuer: string; audience: string; mode: Config["AUTH_MODE"] };

/** The claim checks of both modes. It does not check the signature: only the two verify functions call it. */
export function sessionFromClaims(claims: Record<string, unknown> | null, expected: Expected, token: string, nowMs = Date.now()): Session | null {
  if (claims === null) return null;
  const cognito = expected.mode === "cognito";
  const read = cognito ? filled : text;
  if (cognito && !read(claims.sub)) return null;
  const exp = claims.exp;
  if (
    claims.iss !== expected.issuer ||
    claims.aud !== expected.audience ||
    claims.token_use !== "id" ||
    typeof exp !== "number" ||
    exp <= nowMs / 1000
  ) {
    return null;
  }

  const groups = Array.isArray(claims["cognito:groups"]) ? claims["cognito:groups"] : [];
  const roles = ROLES.filter((role) => groups.includes(role));
  if (roles.length !== 1) return null;

  // A cookie with no name (from before names existed) is refused: a screen never shows an id as a name.
  const displayName = read(claims.name);
  if (!displayName) return null;
  const previous = text(claims["custom:previous_login_at"]);
  const profile = {
    displayName,
    ...(cognito ? {} : { previousLoginAt: previous && !Number.isNaN(Date.parse(previous)) ? previous : null }),
  };
  const common = { ...profile, token, expiresAt: exp };

  if (roles[0] === "therapist") {
    // Cognito picks sub itself, so there the id is a claim that only an admin sets.
    const therapistId = read(claims[cognito ? "custom:therapist_id" : "sub"]);
    return therapistId ? { role: "therapist", therapistId, ...common } : null;
  }
  const patientId = read(claims["custom:patient_id"]);
  const therapistId = read(claims["custom:therapist_id"]);
  if (!patientId || !therapistId) return null;
  const therapistName = read(claims["custom:therapist_name"]);
  return { role: "patient", therapistId, patientId, ...(therapistName ? { therapistName } : {}), ...common };
}
