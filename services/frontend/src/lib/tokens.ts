// Dev login tokens (M4.1 "Dev login"): HS256 with the shape of a Cognito ID token.
// Only node:crypto here: scripts/seed-local.mjs imports this file directly.
import { createHmac, timingSafeEqual } from "node:crypto";

import type { Config } from "./config";

export type Role = "therapist" | "patient";
export type TherapistIdentity = { role: "therapist"; therapistId: string };
export type PatientIdentity = { role: "patient"; therapistId: string; patientId: string };
export type Identity = TherapistIdentity | PatientIdentity;
export type Session = Identity & { token: string; expiresAt: number };

export type TokenSettings = { issuer: string; audience: string; secret: string; ttlMinutes: number };

// The cookie that holds the token.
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

export function signToken(identity: Identity, settings: TokenSettings, nowMs = Date.now()): string {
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
  if (identity.role === "patient") {
    claims["custom:patient_id"] = identity.patientId;
    claims["custom:therapist_id"] = identity.therapistId;
  }
  const body = `${encode(HEADER)}.${encode(claims)}`;
  return `${body}.${signature(body, settings.secret).toString("base64url")}`;
}

function decode(part: string): Record<string, unknown> | null {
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

/** The session in a token, or null if the token is not one this server signed and still valid. */
export function verifyToken(token: string | undefined, settings: TokenSettings, nowMs = Date.now()): Session | null {
  const parts = token?.split(".") ?? [];
  if (parts.length !== 3) return null;
  const [header, payload, signed] = parts;

  if (decode(header)?.alg !== "HS256") return null;
  const expected = signature(`${header}.${payload}`, settings.secret);
  const given = Buffer.from(signed, "base64url");
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;

  const claims = decode(payload);
  if (claims === null) return null;
  const exp = claims.exp;
  if (
    claims.iss !== settings.issuer ||
    claims.aud !== settings.audience ||
    claims.token_use !== "id" ||
    typeof exp !== "number" ||
    exp <= nowMs / 1000
  ) {
    return null;
  }

  const groups = Array.isArray(claims["cognito:groups"]) ? claims["cognito:groups"] : [];
  const roles = ROLES.filter((role) => groups.includes(role));
  if (roles.length !== 1) return null;

  if (roles[0] === "therapist") {
    const therapistId = text(claims.sub);
    return therapistId ? { role: "therapist", therapistId, token: token!, expiresAt: exp } : null;
  }
  const patientId = text(claims["custom:patient_id"]);
  const therapistId = text(claims["custom:therapist_id"]);
  return patientId && therapistId ? { role: "patient", therapistId, patientId, token: token!, expiresAt: exp } : null;
}
