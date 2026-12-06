import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { addUser } from "../../lib/dev-users";
import { hashPassword } from "../../lib/passwords";
import { verifyToken } from "../../lib/tokens";
import { Redirect, TEST_ENV, TEST_TOKEN_SETTINGS } from "../../test/env";

// scrypt is slow on purpose (about 0.1 to 0.7 s per check, depending on the machine).
vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });

type Cookie = { name: string; value: string; [option: string]: unknown };
const jar = new Map<string, Cookie>();

vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => jar.get(name),
    set: (cookie: Cookie) => jar.set(cookie.name, cookie),
    delete: (name: string) => jar.delete(name),
  }),
}));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw new Redirect(url);
  },
}));

const { login, logout } = await import("./actions");

let dir: string;
let usersFile: string;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "tb-actions-"));
  usersFile = join(dir, "users.json");
  await addUser(usersFile, {
    username: "therapist-demo",
    role: "therapist",
    therapist_id: "therapist-demo",
    display_name: "ד״ר דנה דמו",
    password: await hashPassword("tttt-tttt-tttt"),
    created_at: "2026-12-04T10:00:00Z",
  });
  await addUser(usersFile, {
    username: "p-k7m2qx",
    role: "patient",
    therapist_id: "therapist-demo",
    patient_id: "patient-1",
    display_name: "נועה דמו",
    password: await hashPassword("pppp-pppp-pppp"),
    created_at: "2026-12-04T10:00:00Z",
  });
});

afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

beforeEach(async () => {
  jar.clear();
  for (const [key, value] of Object.entries(TEST_ENV)) vi.stubEnv(key, value);
  vi.stubEnv("DEV_USERS_FILE", usersFile);
  await rm(join(dir, ".dev-last-login.json"), { force: true });
});

afterEach(() => vi.unstubAllEnvs());

function form(username: string, password: string): FormData {
  const data = new FormData();
  data.set("username", username);
  data.set("password", password);
  return data;
}

async function redirectOf(action: Promise<unknown>): Promise<string> {
  const outcome = await action.then(
    (value) => new Error(`no redirect: ${JSON.stringify(value)}`),
    (reason: unknown) => reason,
  );
  if (!(outcome instanceof Redirect)) throw outcome;
  return outcome.url;
}

describe("login (one form for every user)", () => {
  it("opens the therapist's home, with the contract cookie flags", async () => {
    expect(await redirectOf(login({}, form("therapist-demo", "tttt-tttt-tttt")))).toBe("/therapist");
    const cookie = jar.get("tb_session")!;
    expect(cookie).toMatchObject({ httpOnly: true, sameSite: "lax", path: "/", maxAge: 3600, secure: false });
    expect(verifyToken(cookie.value, TEST_TOKEN_SETTINGS)).toMatchObject({
      role: "therapist",
      therapistId: "therapist-demo",
    });
  });

  it("opens the patient's home, with both ids from the user record", async () => {
    expect(await redirectOf(login({}, form("p-k7m2qx", "pppp-pppp-pppp")))).toBe("/patient");
    expect(verifyToken(jar.get("tb_session")!.value, TEST_TOKEN_SETTINGS)).toMatchObject({
      role: "patient",
      therapistId: "therapist-demo",
      patientId: "patient-1",
    });
  });

  // Named: same error for a wrong password and an unknown user, and no cookie.
  it("gives a wrong password and an unknown user the same answer", async () => {
    const wrong = await login({}, form("therapist-demo", "wrong-wrong-wrong"));
    const unknown = await login({}, form("p-nobody", "wrong-wrong-wrong"));
    expect(wrong).toEqual({ error: "invalid-credentials", username: "therapist-demo" });
    expect(unknown).toEqual({ error: "invalid-credentials", username: "p-nobody" });
    expect(jar.size).toBe(0);
  });

  it("asks for both fields", async () => {
    expect(await login({}, form("", ""))).toEqual({ error: "missing-credentials", username: "" });
    expect(await login({}, form("therapist-demo", ""))).toEqual({
      error: "missing-credentials",
      username: "therapist-demo",
    });
    expect(jar.size).toBe(0);
  });

  it("reports a locked username", async () => {
    for (let i = 0; i < 4; i++) await login({}, form("p-locked", "wrong"));
    expect(await login({}, form("p-locked", "wrong"))).toEqual({ error: "locked", username: "p-locked" });
  });

  it("reports the login as unavailable when the users file cannot be read", async () => {
    vi.stubEnv("DEV_USERS_FILE", dir); // a folder, not a file
    expect(await login({}, form("therapist-demo", "tttt-tttt-tttt"))).toEqual({
      error: "login-unavailable",
      username: "therapist-demo",
    });
  });
});

describe("the session cookie carries the profile (S1)", () => {
  const payload = () => JSON.parse(Buffer.from(jar.get("tb_session")!.value.split(".")[1], "base64url").toString());

  it("holds role, id, display name and, for a patient, the therapist's name", async () => {
    await redirectOf(login({}, form("p-k7m2qx", "pppp-pppp-pppp")));
    expect(verifyToken(jar.get("tb_session")!.value, TEST_TOKEN_SETTINGS)).toMatchObject({
      role: "patient",
      patientId: "patient-1",
      displayName: "נועה דמו",
      therapistName: "ד״ר דנה דמו",
      previousLoginAt: null,
    });
  });

  it("holds the previous login time on the second login", async () => {
    await redirectOf(login({}, form("therapist-demo", "tttt-tttt-tttt")));
    expect(verifyToken(jar.get("tb_session")!.value, TEST_TOKEN_SETTINGS)?.previousLoginAt).toBeNull();
    await redirectOf(login({}, form("therapist-demo", "tttt-tttt-tttt")));
    expect(verifyToken(jar.get("tb_session")!.value, TEST_TOKEN_SETTINGS)?.previousLoginAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });

  // Named: no password hash, no password and no secret ever reach the cookie.
  it("never holds a password hash, a password or the secret", async () => {
    await redirectOf(login({}, form("p-k7m2qx", "pppp-pppp-pppp")));
    const { value } = jar.get("tb_session")!;
    const stored = await readFile(usersFile, "utf8");
    const hash = (JSON.parse(stored).users as Array<{ password: string }>)[1].password;
    const everything = `${value} ${Buffer.from(value.split(".")[1], "base64url").toString()}`;
    expect(everything).not.toContain(hash);
    expect(everything).not.toContain("scrypt$");
    expect(everything).not.toContain("pppp-pppp-pppp");
    expect(everything).not.toContain(TEST_ENV.DEV_JWT_SECRET);
    expect(Object.keys(payload()).sort()).toEqual(
      ["aud", "cognito:groups", "custom:patient_id", "custom:therapist_id", "custom:therapist_name", "exp", "iat", "iss", "name", "sub", "token_use"].sort(),
    );
  });
});

describe("logout", () => {
  it("clears the session cookie and returns to the login screen", async () => {
    jar.set("tb_session", { name: "tb_session", value: "anything" });
    expect(await redirectOf(logout())).toBe("/login");
    expect(jar.has("tb_session")).toBe(false);
  });
});
