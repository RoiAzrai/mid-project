// AUTH_MODE=cognito: checks a Cognito ID token (RS256) against the user pool's published keys, as the services do.
import { createPublicKey, verify, type JsonWebKey, type KeyObject } from "node:crypto";

import type { Config } from "./config";
import { decodePart, sessionFromClaims, type Session } from "./tokens";

/** The pool's keys cannot be read, so no token can be checked. Not the same as a bad token. */
export class KeysUnavailableError extends Error {
  constructor() {
    super("the user pool's keys are not available");
  }
}

// An unknown key id may be a new key or an invented one, so it does not cause a request each time.
const MIN_REFETCH_MS = 30_000;

type Keys = Map<string, KeyObject>;
type KeySource = (kid: string, config: Config) => Promise<KeyObject | undefined>;

async function download(get: typeof fetch, config: Config): Promise<Keys> {
  const response = await get(`${config.AUTH_ISSUER}/.well-known/jwks.json`, {
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.timeout(config.SERVICE_TIMEOUT_SECONDS * 1000),
  });
  if (!response.ok) throw new KeysUnavailableError();
  const { keys } = (await response.json()) as { keys: (JsonWebKey & { kid?: unknown })[] };
  const usable = keys.filter((key) => key.kty === "RSA" && typeof key.kid === "string");
  if (usable.length === 0) throw new KeysUnavailableError();
  return new Map(usable.map((key) => [key.kid as string, createPublicKey({ key, format: "jwk" })]));
}

/** Keeps the keys for AUTH_JWKS_CACHE_SECONDS. If a later fetch fails, the keys it has stay in use. */
export function createKeySource({ fetch: get, now = Date.now }: { fetch?: typeof fetch; now?: () => number } = {}): KeySource {
  let cached: { keys: Keys; at: number } | undefined;
  let lastTry = 0;
  let running: Promise<void> | undefined;

  async function refresh(config: Config): Promise<void> {
    lastTry = now();
    try {
      cached = { keys: await download(get ?? fetch, config), at: now() };
    } catch {
      if (!cached) throw new KeysUnavailableError();
      console.error("login: the user pool's keys cannot be refreshed");
    }
  }

  return async (kid, config) => {
    const old = !cached || now() - cached.at > config.AUTH_JWKS_CACHE_SECONDS * 1000;
    if (!cached || ((old || !cached.keys.has(kid)) && now() - lastTry >= MIN_REFETCH_MS)) {
      running ??= refresh(config).finally(() => (running = undefined));
      await running;
    }
    return cached?.keys.get(kid);
  };
}

const poolKeys = createKeySource();

/** The session in a token, or null if it is not a valid ID token of this pool and client. Throws KeysUnavailableError. */
export async function verifyCognitoToken(token: string | undefined, config: Config, keys: KeySource = poolKeys): Promise<Session | null> {
  const parts = token?.split(".") ?? [];
  if (!token || parts.length !== 3) return null;
  const [header, payload, signed] = parts;
  const { alg, kid } = decodePart(header) ?? {};
  if (alg !== "RS256" || typeof kid !== "string") return null;

  // The claims first: a token that would be refused anyway asks for no key. Nothing is returned before the signature.
  const session = sessionFromClaims(decodePart(payload), { issuer: config.AUTH_ISSUER, audience: config.AUTH_AUDIENCE, mode: "cognito" }, token);
  if (!session) return null;
  const key = await keys(kid, config);
  if (!key || !verify("RSA-SHA256", Buffer.from(`${header}.${payload}`), key, Buffer.from(signed, "base64url"))) return null;
  return session;
}
