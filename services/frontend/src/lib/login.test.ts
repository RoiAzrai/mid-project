import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi, type Mock } from "vitest";

import { addUser } from "./dev-users";
import { createAuthenticator } from "./login";
import { DUMMY_HASH, hashPassword, verifyPassword } from "./passwords";

// scrypt is slow on purpose (about 0.1 to 0.7 s per check, depending on the machine).
vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });

const THERAPIST_PASSWORD = "tttt-tttt-tttt";
const PATIENT_PASSWORD = "pppp-pppp-pppp";
const MINUTE = 60_000;

let dir: string;
let file: string;
let lastLoginFile: string;
let clock: number;
let sleep: Mock<(ms: number) => Promise<void>>;
let verify: Mock<typeof verifyPassword>;
let consoleCalls: unknown[][];

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "tb-login-"));
  file = join(dir, "users.json");
  lastLoginFile = join(dir, ".dev-last-login.json");
  await addUser(file, {
    username: "therapist-demo",
    role: "therapist",
    therapist_id: "therapist-demo",
    display_name: "ד״ר דנה דמו",
    password: await hashPassword(THERAPIST_PASSWORD),
    created_at: "2026-12-04T10:00:00Z",
  });
  await addUser(file, {
    username: "p-k7m2qx",
    role: "patient",
    therapist_id: "therapist-demo",
    patient_id: "patient-1",
    display_name: "נועה דמו",
    password: await hashPassword(PATIENT_PASSWORD),
    created_at: "2026-12-04T10:00:00Z",
  });
});

afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

beforeEach(async () => {
  await rm(lastLoginFile, { recursive: true, force: true });
  clock = Date.UTC(2026, 11, 4, 10, 0, 0);
  sleep = vi.fn<(ms: number) => Promise<void>>().mockResolvedValue(undefined);
  verify = vi.fn<typeof verifyPassword>(verifyPassword);
  consoleCalls = [];
  for (const level of ["log", "info", "warn", "error", "debug"] as const) {
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
      consoleCalls.push(args);
    });
  }
});

afterEach(() => vi.restoreAllMocks());

function authenticator(usersFile = file) {
  return createAuthenticator({
    usersFile,
    maxFailures: 5,
    lockMs: 15 * MINUTE,
    failureDelayMs: 400,
    now: () => clock,
    sleep,
    verify,
  });
}

describe("authenticate: one login for every user", () => {
  // Named: the role comes from the user record, never from the screen.
  it("detects a therapist from the user record", async () => {
    await expect(authenticator()("therapist-demo", THERAPIST_PASSWORD)).resolves.toEqual({
      ok: true,
      identity: { role: "therapist", therapistId: "therapist-demo", displayName: "ד״ר דנה דמו", previousLoginAt: null },
    });
  });

  it("detects a patient and takes both ids from the user record", async () => {
    await expect(authenticator()("p-k7m2qx", PATIENT_PASSWORD)).resolves.toEqual({
      ok: true,
      identity: {
        role: "patient",
        therapistId: "therapist-demo",
        patientId: "patient-1",
        displayName: "נועה דמו",
        previousLoginAt: null,
        therapistName: "ד״ר דנה דמו",
      },
    });
  });

  it("ignores case and spaces around the username, not in the password", async () => {
    const auth = authenticator();
    await expect(auth("  P-K7M2QX ", PATIENT_PASSWORD)).resolves.toMatchObject({ ok: true });
    await expect(auth("p-k7m2qx", ` ${PATIENT_PASSWORD}`)).resolves.toMatchObject({ ok: false });
  });
});

describe("authenticate: name and last login (S1)", () => {
  it("never shows an id as a name: the session name is the user record's display_name", async () => {
    const result = await authenticator()("p-k7m2qx", PATIENT_PASSWORD);
    expect(result).toMatchObject({ ok: true, identity: { displayName: "נועה דמו" } });
  });

  it("gives null on a first login and the first login's time on the second", async () => {
    const auth = authenticator();
    const first = await auth("therapist-demo", THERAPIST_PASSWORD);
    expect(first).toMatchObject({ ok: true, identity: { previousLoginAt: null } });
    clock += 5 * MINUTE;
    const second = await auth("therapist-demo", THERAPIST_PASSWORD);
    expect(second).toMatchObject({ ok: true, identity: { previousLoginAt: "2026-12-04T10:00:00Z" } });
    clock += 5 * MINUTE;
    const third = await auth("therapist-demo", THERAPIST_PASSWORD);
    expect(third).toMatchObject({ ok: true, identity: { previousLoginAt: "2026-12-04T10:05:00Z" } });
  });

  it("keeps each user's last login apart", async () => {
    const auth = authenticator();
    await auth("therapist-demo", THERAPIST_PASSWORD);
    expect(await auth("p-k7m2qx", PATIENT_PASSWORD)).toMatchObject({ ok: true, identity: { previousLoginAt: null } });
  });

  it("does not record a failed login", async () => {
    const auth = authenticator();
    await auth("therapist-demo", "wrong");
    expect(await auth("therapist-demo", THERAPIST_PASSWORD)).toMatchObject({ identity: { previousLoginAt: null } });
  });

  // Named: a broken last-login file never blocks a login.
  it("logs in when the last-login file is corrupt, unwritable or missing", async () => {
    await writeFile(lastLoginFile, "{not json");
    expect(await authenticator()("therapist-demo", THERAPIST_PASSWORD)).toMatchObject({
      ok: true,
      identity: { previousLoginAt: null },
    });
    await rm(lastLoginFile, { force: true });
    await mkdir(lastLoginFile); // a folder: reading and replacing it both fail
    expect(await authenticator()("therapist-demo", THERAPIST_PASSWORD)).toMatchObject({ ok: true });
    await rm(lastLoginFile, { recursive: true });
    const nowhere = createAuthenticator({
      usersFile: file,
      lastLoginFile: join(dir, "no-such-folder", "last.json"),
      maxFailures: 5,
      lockMs: MINUTE,
      failureDelayMs: 0,
      now: () => clock,
      sleep,
    });
    expect(await nowhere("therapist-demo", THERAPIST_PASSWORD)).toMatchObject({ ok: true });
  });

  it("logs a patient in even when no therapist user is found, with no therapist name", async () => {
    const orphan = join(dir, "orphan.json");
    await addUser(orphan, {
      username: "p-orphan",
      role: "patient",
      therapist_id: "nobody",
      patient_id: "patient-9",
      display_name: "שירה דמו",
      password: await hashPassword("pppp-pppp-pppp"),
      created_at: "2026-12-04T10:00:00Z",
    });
    const result = await authenticator(orphan)("p-orphan", "pppp-pppp-pppp");
    expect(result).toMatchObject({ ok: true, identity: { displayName: "שירה דמו" } });
    expect(result.ok && "therapistName" in result.identity).toBe(false);
  });

  it("is unavailable, with the way to repair it, when a user has no display_name", async () => {
    const old = join(dir, "old.json");
    await writeFile(
      old,
      JSON.stringify({ users: [{ username: "x", role: "therapist", therapist_id: "t", password: "p", created_at: "c" }] }),
    );
    expect(await authenticator(old)("x", "anything")).toEqual({ ok: false, reason: "unavailable" });
    expect(consoleCalls.flat().join(" ")).toContain("seed:local -- --reset");
  });

  it("never logs a name or a time", async () => {
    const auth = authenticator();
    await auth("therapist-demo", THERAPIST_PASSWORD);
    await auth("therapist-demo", THERAPIST_PASSWORD);
    const logged = consoleCalls.flat().join(" ");
    expect(logged).not.toContain("דמו");
    expect(logged).not.toContain("2026-12-04");
  });
});

describe("authenticate: no user enumeration", () => {
  // Named: a wrong password and an unknown user give exactly the same answer.
  it("answers a wrong password and an unknown user the same way", async () => {
    const auth = authenticator();
    const wrongPassword = await auth("therapist-demo", "wrong-wrong-wrong");
    const unknownUser = await auth("p-nobody", "wrong-wrong-wrong");
    expect(wrongPassword).toEqual({ ok: false, reason: "invalid" });
    expect(unknownUser).toEqual(wrongPassword);
  });

  // Named: an unknown user still costs one scrypt check, so timing does not reveal it.
  it("still runs scrypt for an unknown user, against the dummy hash", async () => {
    await authenticator()("p-nobody", "anything");
    expect(verify).toHaveBeenCalledTimes(1);
    expect(verify).toHaveBeenCalledWith("anything", DUMMY_HASH);
  });

  it("waits the failure delay after every failure, and not after a success", async () => {
    const auth = authenticator();
    await auth("therapist-demo", "wrong");
    await auth("p-nobody", "wrong");
    expect(sleep).toHaveBeenNthCalledWith(1, 400);
    expect(sleep).toHaveBeenNthCalledWith(2, 400);
    await auth("therapist-demo", THERAPIST_PASSWORD);
    expect(sleep).toHaveBeenCalledTimes(2);
  });
});

describe("authenticate: rate limit", () => {
  // Named: 5 failures lock the username, even the right password is refused while locked.
  it("locks a username after 5 failures", async () => {
    const auth = authenticator();
    for (let i = 0; i < 4; i++) expect(await auth("therapist-demo", "wrong")).toEqual({ ok: false, reason: "invalid" });
    expect(await auth("therapist-demo", "wrong")).toEqual({ ok: false, reason: "locked" });
    expect(await auth("therapist-demo", THERAPIST_PASSWORD)).toEqual({ ok: false, reason: "locked" });
  });

  // Named: an unknown username locks the same way, so the lock reveals nothing either.
  it("locks an unknown username after 5 failures too", async () => {
    const auth = authenticator();
    for (let i = 0; i < 4; i++) await auth("p-nobody", "wrong");
    expect(await auth("p-nobody", "wrong")).toEqual({ ok: false, reason: "locked" });
  });

  it("locks one username without locking the others", async () => {
    const auth = authenticator();
    for (let i = 0; i < 5; i++) await auth("therapist-demo", "wrong");
    await expect(auth("p-k7m2qx", PATIENT_PASSWORD)).resolves.toMatchObject({ ok: true });
  });

  it("unlocks after the lock time", async () => {
    const auth = authenticator();
    for (let i = 0; i < 5; i++) await auth("therapist-demo", "wrong");
    clock += 15 * MINUTE + 1;
    await expect(auth("therapist-demo", THERAPIST_PASSWORD)).resolves.toMatchObject({ ok: true });
  });

  it("counts only failures inside the lock window", async () => {
    const auth = authenticator();
    for (let i = 0; i < 4; i++) await auth("therapist-demo", "wrong");
    clock += 15 * MINUTE + 1;
    expect(await auth("therapist-demo", "wrong")).toEqual({ ok: false, reason: "invalid" });
  });

  // Named: a success clears the failure count.
  it("clears the failure count after a success", async () => {
    const auth = authenticator();
    for (let i = 0; i < 4; i++) await auth("therapist-demo", "wrong");
    await expect(auth("therapist-demo", THERAPIST_PASSWORD)).resolves.toMatchObject({ ok: true });
    for (let i = 0; i < 4; i++) expect(await auth("therapist-demo", "wrong")).toEqual({ ok: false, reason: "invalid" });
  });
});

describe("authenticate: failures of the users file", () => {
  it("reports the login as unavailable when the users file is broken", async () => {
    const broken = join(dir, "broken.json");
    await writeFile(broken, "{not json");
    await expect(authenticator(broken)("therapist-demo", THERAPIST_PASSWORD)).resolves.toEqual({
      ok: false,
      reason: "unavailable",
    });
  });

  it("refuses empty fields without reading the file", async () => {
    const auth = authenticator();
    await expect(auth("", THERAPIST_PASSWORD)).resolves.toEqual({ ok: false, reason: "invalid" });
    await expect(auth("therapist-demo", "")).resolves.toEqual({ ok: false, reason: "invalid" });
    expect(verify).not.toHaveBeenCalled();
  });
});

// Named: no credential ever reaches a log line.
describe("authenticate: never logs a credential", () => {
  it("logs no username, password or hash in any outcome", async () => {
    const broken = join(dir, "broken2.json");
    await writeFile(broken, "{not json");
    const auth = authenticator();
    await auth("therapist-demo", THERAPIST_PASSWORD);
    await auth("p-k7m2qx", "wrong-secret-typed");
    await auth("p-nobody", "another-secret-typed");
    for (let i = 0; i < 5; i++) await auth("p-nobody", "another-secret-typed");
    await authenticator(broken)("therapist-demo", THERAPIST_PASSWORD);

    const logged = JSON.stringify(consoleCalls);
    for (const secret of [THERAPIST_PASSWORD, PATIENT_PASSWORD, "wrong-secret-typed", "another-secret-typed", "therapist-demo", "p-k7m2qx", "p-nobody", "scrypt$"]) {
      expect(logged).not.toContain(secret);
    }
  });
});
