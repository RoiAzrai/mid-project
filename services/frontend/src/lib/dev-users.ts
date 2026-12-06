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

export function normalizeUsername(username: string): string {
  return username.trim().toLowerCase();
}

function isUser(value: unknown): value is DevUser {
  if (value === null || typeof value !== "object") return false;
  const user = value as Record<string, unknown>;
  const text = (key: string) => typeof user[key] === "string" && (user[key] as string).length > 0;
  if (!text("username") || !text("therapist_id") || !text("password") || !text("created_at")) return false;
  if (user.role === "therapist") return user.patient_id === undefined;
  return user.role === "patient" && text("patient_id");
}

export async function readUsers(file: string): Promise<DevUser[]> {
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
  if (!Array.isArray(users) || !users.every(isUser)) throw new DevUsersError("the users file has an invalid user");
  return users;
}

export async function findUser(file: string, username: string): Promise<DevUser | undefined> {
  const wanted = normalizeUsername(username);
  return (await readUsers(file)).find((user) => normalizeUsername(user.username) === wanted);
}

// Writes in this process run one after another, so two changes never overwrite each other.
let queue: Promise<unknown> = Promise.resolve();

function change(file: string, update: (users: DevUser[]) => DevUser[]): Promise<void> {
  const run = queue.then(async () => {
    const users = update(await readUsers(file));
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
