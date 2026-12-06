// Dev login users (M4.1 "Dev login"): one JSON file at DEV_USERS_FILE, written only by the
// Next server and scripts/seed-local.mjs. It holds scrypt hashes, never passwords.
// Only node built-ins here: the seed script imports this file directly.
import { randomBytes } from "node:crypto";
import { chmod, readFile, rename, rm, writeFile } from "node:fs/promises";

export type DevUser = {
  username: string;
  role: "therapist" | "patient";
  therapist_id: string;
  patient_id?: string;
  display_name: string; // a fake name: synthetic data only
  password: string;
  created_at: string;
};

/** The users file is broken, or a change would break a rule (duplicate username or patient). */
export class DevUsersError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DevUsersError";
  }
}

export const RESET_HINT = "run `npm run seed:local -- --reset` in services/frontend";

export function normalizeUsername(username: string): string {
  return username.trim().toLowerCase();
}

/** Whether the user has the fields every user had before display names (so only the name may be missing). */
function isUser(value: unknown, needName: boolean): value is DevUser {
  if (value === null || typeof value !== "object") return false;
  const user = value as Record<string, unknown>;
  const text = (key: string) => typeof user[key] === "string" && (user[key] as string).length > 0;
  if (!text("username") || !text("therapist_id") || !text("password") || !text("created_at")) return false;
  if (needName && !text("display_name")) return false;
  if (user.role === "therapist") return user.patient_id === undefined;
  return user.role === "patient" && text("patient_id");
}

/**
 * Login reads strictly: every user needs a display_name. Only the seed and the writers below pass
 * allowMissingNames, so an older file can be repaired with --reset.
 */
export async function readUsers(file: string, { allowMissingNames = false } = {}): Promise<DevUser[]> {
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw new DevUsersError("the users file cannot be read");
  }
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new DevUsersError("the users file is not valid JSON");
  }
  const users = (data as { users?: unknown })?.users;
  if (!Array.isArray(users) || !users.every((user) => isUser(user, false))) {
    throw new DevUsersError("the users file has an invalid user");
  }
  if (!allowMissingNames && !users.every((user) => isUser(user, true))) {
    throw new DevUsersError(`the users file has a user with no display_name: ${RESET_HINT}`);
  }
  return users;
}

/** The therapist's own login, for the name a patient sees. */
export async function findTherapist(file: string, therapistId: string): Promise<DevUser | undefined> {
  return (await readUsers(file)).find((user) => user.role === "therapist" && user.therapist_id === therapistId);
}

export async function findUser(file: string, username: string): Promise<DevUser | undefined> {
  const wanted = normalizeUsername(username);
  return (await readUsers(file)).find((user) => normalizeUsername(user.username) === wanted);
}

// Writes in this process run one after another, so two changes never overwrite each other.
let queue: Promise<unknown> = Promise.resolve();

function change(file: string, update: (users: DevUser[]) => DevUser[]): Promise<void> {
  const run = queue.then(async () => {
    const users = update(await readUsers(file, { allowMissingNames: true }));
    // Atomic: a reader sees the old file or the new one, never half of one.
    const temp = `${file}.${randomBytes(6).toString("hex")}.tmp`;
    try {
      await writeFile(temp, `${JSON.stringify({ users }, null, 2)}\n`, { mode: 0o600 });
      await chmod(temp, 0o600);
      await rename(temp, file);
    } catch (error) {
      await rm(temp, { force: true });
      throw error;
    }
  });
  queue = run.catch(() => undefined);
  return run;
}

export function addUser(file: string, user: DevUser): Promise<void> {
  return change(file, (users) => {
    const name = normalizeUsername(user.username);
    if (users.some((other) => normalizeUsername(other.username) === name)) {
      throw new DevUsersError("the username is taken");
    }
    if (user.patient_id && users.some((other) => other.patient_id === user.patient_id)) {
      throw new DevUsersError("this patient already has a login");
    }
    return [...users, { ...user, username: name }];
  });
}

export function setPassword(file: string, username: string, passwordHash: string): Promise<void> {
  const name = normalizeUsername(username);
  return change(file, (users) => {
    if (!users.some((user) => normalizeUsername(user.username) === name)) throw new DevUsersError("no such user");
    return users.map((user) => (normalizeUsername(user.username) === name ? { ...user, password: passwordHash } : user));
  });
}

/** Replaces the user with this username, or adds it. Used by the seed to give every user a name and a new password. */
export function upsertUser(file: string, user: DevUser): Promise<void> {
  const name = normalizeUsername(user.username);
  return change(file, (users) => {
    const next = { ...user, username: name };
    return users.some((other) => normalizeUsername(other.username) === name)
      ? users.map((other) => (normalizeUsername(other.username) === name ? next : other))
      : [...users, next];
  });
}

/**
 * What `seed:local -- --reset` removes: a user with no display_name (left from before names), and a
 * login of this therapist's patient whose record no longer exists (a records-service restart).
 */
export function isOrphan(user: DevUser, therapistId: string, patientIds: ReadonlySet<string>): boolean {
  if (!user.display_name) return true;
  return user.role === "patient" && user.therapist_id === therapistId && !patientIds.has(user.patient_id ?? "");
}

/** Removes every user the test accepts. Returns how many were removed. */
export async function removeUsers(file: string, shouldRemove: (user: DevUser) => boolean): Promise<number> {
  let removed = 0;
  await change(file, (users) => {
    const kept = users.filter((user) => !shouldRemove(user));
    removed = users.length - kept.length;
    return kept;
  });
  return removed;
}
