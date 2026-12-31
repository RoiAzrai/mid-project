// One login for every user (M4.1 "Dev login"): the role and the ids come from the user record.
// AUTH_MODE=cognito signs in through lib/cognito-login.ts instead.
import { isLocked, recordFailure, type Limiter } from "./attempts";
import { getConfig } from "./config";
import { DevUsersError, findTherapist, findUser, normalizeUsername } from "./dev-users";
import { lastLoginPath, recordLogin } from "./last-login";
import { DUMMY_HASH, verifyPassword } from "./passwords";
import type { Identity, Profile } from "./tokens";

export type AuthResult = { ok: true; identity: Identity & Profile } | { ok: false; reason: "invalid" | "locked" | "unavailable" };

type Options = {
  usersFile: string;
  lastLoginFile?: string;
  maxFailures: number;
  lockMs: number;
  failureDelayMs: number;
  limiter?: Limiter;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  verify?: (password: string, stored: string) => Promise<boolean>;
};

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export function createAuthenticator({
  usersFile,
  lastLoginFile = lastLoginPath(usersFile),
  maxFailures,
  lockMs,
  failureDelayMs,
  limiter = new Map(),
  now = Date.now,
  sleep = wait,
  verify = verifyPassword,
}: Options) {
  async function fail(key: string): Promise<AuthResult> {
    const locked = recordFailure(limiter, key, { maxFailures, lockMs, time: now() });
    await sleep(failureDelayMs);
    return { ok: false, reason: locked ? "locked" : "invalid" };
  }

  return async function authenticate(username: string, password: string): Promise<AuthResult> {
    const key = normalizeUsername(username);
    if (!key || !password) return { ok: false, reason: "invalid" };

    if (isLocked(limiter, key, now())) {
      await sleep(failureDelayMs);
      return { ok: false, reason: "locked" };
    }

    let user;
    try {
      user = await findUser(usersFile, key);
    } catch (error) {
      if (!(error instanceof DevUsersError)) throw error;
      console.error(`login: ${error.message}`); // never the username
      return { ok: false, reason: "unavailable" };
    }

    // An unknown user costs the same scrypt check as a known one.
    const matches = await verify(password, user?.password ?? DUMMY_HASH);
    if (!user || !matches) return fail(key);

    limiter.delete(key);
    let therapistName: string | undefined;
    if (user.role === "patient") {
      try {
        therapistName = (await findTherapist(usersFile, user.therapist_id))?.display_name;
      } catch (error) {
        if (!(error instanceof DevUsersError)) throw error;
      }
    }
    const previousLoginAt = await recordLogin(lastLoginFile, user.username, new Date(now()).toISOString().replace(/\.\d{3}Z$/, "Z"));
    const profile = { displayName: user.display_name, previousLoginAt };
    const identity =
      user.role === "therapist"
        ? ({ role: "therapist", therapistId: user.therapist_id, ...profile } as const)
        : ({
            role: "patient",
            therapistId: user.therapist_id,
            patientId: user.patient_id!,
            ...profile,
            ...(therapistName ? { therapistName } : {}),
          } as const);
    return { ok: true, identity };
  };
}

// One limiter for the whole server process. A restart clears it (accepted for dev login).
const sharedLimiter: Limiter = new Map();

export function authenticate(username: string, password: string): Promise<AuthResult> {
  const config = getConfig();
  return createAuthenticator({
    usersFile: config.DEV_USERS_FILE ?? "",
    lastLoginFile: lastLoginPath(config.DEV_USERS_FILE ?? "", config.DEV_LAST_LOGIN_FILE),
    maxFailures: config.LOGIN_MAX_FAILURES,
    lockMs: config.LOGIN_LOCK_MINUTES * 60_000,
    failureDelayMs: config.LOGIN_FAILURE_DELAY_MS,
    limiter: sharedLimiter,
  })(username, password);
}
