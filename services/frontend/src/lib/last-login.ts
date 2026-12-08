// When each user last signed in, for "התחברות אחרונה" on the home screens. A small JSON file next to
// the users file, never inside it (that file holds hashes). Only node built-ins here.
import { randomBytes } from "node:crypto";
import { chmod, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

export const DEFAULT_LAST_LOGIN_NAME = ".dev-last-login.json";

/** DEV_LAST_LOGIN_FILE, or a file next to the users file. */
export function lastLoginPath(usersFile: string, override?: string): string {
  return override ?? join(dirname(usersFile), DEFAULT_LAST_LOGIN_NAME);
}

/** A missing, unreadable or corrupt file is an empty one: it must never block a login. */
async function readTimes(file: string): Promise<Record<string, string>> {
  try {
    const data: unknown = JSON.parse(await readFile(file, "utf8"));
    if (data === null || typeof data !== "object" || Array.isArray(data)) return {};
    return Object.fromEntries(
      Object.entries(data).filter(([, value]) => typeof value === "string" && !Number.isNaN(Date.parse(value))),
    ) as Record<string, string>;
  } catch {
    return {};
  }
}

// Writes in this process run one after another, so two logins never overwrite each other.
let queue: Promise<unknown> = Promise.resolve();

/**
 * Returns the user's previous login time (null the first time) and stores `now` in its place.
 * Never throws and never logs a value: if the file cannot be written the login still goes on.
 */
export function recordLogin(file: string, username: string, now: string): Promise<string | null> {
  const run = queue.then(async () => {
    const times = await readTimes(file);
    const previous = times[username] ?? null;
    // Atomic: a reader sees the old file or the new one, never half of one.
    const temp = `${file}.${randomBytes(6).toString("hex")}.tmp`;
    try {
      await writeFile(temp, `${JSON.stringify({ ...times, [username]: now }, null, 2)}\n`, { mode: 0o600 });
      await chmod(temp, 0o600);
      await rename(temp, file);
    } catch {
      await rm(temp, { force: true });
      console.error("login: the last-login file cannot be written");
    }
    return previous;
  });
  queue = run.catch(() => undefined);
  return run;
}
