// A made-up user pool for tests: a local key pair signs the tokens, and nothing here touches the network.
import { generateKeyPairSync, sign } from "node:crypto";

import { TEST_ENV } from "./env";

export const TEST_POOL = "https://cognito-idp.us-east-1.amazonaws.com/us-east-1_TestPool1";
export const TEST_CLIENT = "testclient0000000000000000";
export const COGNITO_ENV = {
  ...TEST_ENV,
  AUTH_MODE: "cognito",
  AUTH_ISSUER: TEST_POOL,
  AUTH_AUDIENCE: TEST_CLIENT,
  COOKIE_SECURE: "true",
} as const;

const encode = (part: object) => Buffer.from(JSON.stringify(part)).toString("base64url");

/** A pool signing key: its public half as a JWK, and a way to sign any header and claims with it. */
export function makePoolKey(kid: string) {
  const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  return {
    jwk: { ...publicKey.export({ format: "jwk" }), kid, alg: "RS256", use: "sig" },
    token(claims: object, header: object = { alg: "RS256", kid }) {
      const body = `${encode(header)}.${encode(claims)}`;
      return `${body}.${sign("RSA-SHA256", Buffer.from(body), privateKey).toString("base64url")}`;
    },
  };
}

/** The claims of a Cognito ID token, as in the AWS developer guide. */
export function poolClaims(role: "therapist" | "patient", changes: Record<string, unknown> = {}) {
  const now = Math.floor(Date.now() / 1000);
  return {
    sub: "11111111-2222-3333-4444-555555555555",
    iss: TEST_POOL,
    aud: TEST_CLIENT,
    token_use: "id",
    auth_time: now,
    iat: now,
    exp: now + 3600,
    "cognito:username": "demo-user",
    "cognito:groups": [role],
    "custom:therapist_id": "therapist-demo",
    ...(role === "therapist"
      ? { name: "ד״ר דנה דמו" }
      : { name: "נועה דמו", "custom:patient_id": "patient-1", "custom:therapist_name": "ד״ר דנה דמו" }),
    ...changes,
  };
}

type CookieOptions = { name: string; [option: string]: unknown };
export type Cookie = CookieOptions & { value: string };

/** Stands in for cookies() and the browser behind it: a `__Host-` cookie is written, or deleted, only as browsers allow. */
export function makeCookieJar() {
  const jar = new Map<string, Cookie>();
  const allowed = ({ name, secure, path, domain }: CookieOptions) =>
    !name.startsWith("__Host-") || (secure === true && path === "/" && domain === undefined);
  const api = {
    get: (name: string) => jar.get(name),
    set: (cookie: Cookie) => void (allowed(cookie) && jar.set(cookie.name, cookie)),
    delete: (target: string | CookieOptions) => {
      const cookie: CookieOptions = typeof target === "string" ? { name: target } : target;
      if (allowed(cookie)) jar.delete(cookie.name);
    },
  };
  return { jar, api };
}

export type FakeCall = { operation: string; body: Record<string, unknown>; url: string; init: RequestInit };
type Reply = { status?: number; body: unknown } | Error;

/** Stands in for fetch: answers each Cognito call from a queue, and the pool's published keys. */
export function makeFakeCognito(jwk: object) {
  const calls: FakeCall[] = [];
  let queue: { operation: string; reply: Reply }[] = [];
  const api = {
    calls,
    keysDown: false,
    reset() {
      calls.length = 0;
      queue = [];
      api.keysDown = false;
    },
    answer(operation: string, body: unknown) {
      queue.push({ operation, reply: { body } });
      return api;
    },
    /** An error in Cognito's own form. */
    refuse(operation: string, type: string, message = "private Cognito text", status = 400) {
      queue.push({ operation, reply: { status, body: { __type: type, message } } });
      return api;
    },
    breakDown(operation: string, reply: Reply = new TypeError("fetch failed")) {
      queue.push({ operation, reply });
      return api;
    },
    waiting: () => queue.length,
    fetch: async (input: unknown, init: RequestInit = {}): Promise<Response> => {
      const url = String(input);
      if (url.endsWith("/.well-known/jwks.json")) {
        if (api.keysDown) throw new TypeError("fetch failed");
        return Response.json({ keys: [jwk] });
      }
      const operation = (new Headers(init.headers).get("x-amz-target") ?? "").split(".")[1];
      calls.push({ operation, body: JSON.parse(String(init.body)), url, init });
      const next = queue.shift();
      if (next?.operation !== operation) throw new Error(`unexpected call ${operation}, expected ${next?.operation}`);
      if (next.reply instanceof Error) throw next.reply;
      const { status = 200, body } = next.reply;
      return new Response(typeof body === "string" ? body : JSON.stringify(body), { status });
    },
  };
  return api;
}
