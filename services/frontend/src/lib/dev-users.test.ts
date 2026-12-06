import { mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { addUser, DevUsersError, findUser, readUsers, setPassword, type DevUser } from "./dev-users";
import { hashPassword } from "./passwords";

// scrypt is slow on purpose (about 0.1 to 0.7 s per check, depending on the machine).
vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });

let dir: string;
let file: string;

const therapist = (password: string): DevUser => ({
  username: "therapist-demo",
  role: "therapist",
  therapist_id: "therapist-demo",
  password,
  created_at: "2026-12-04T10:00:00Z",
});
const patient = (username: string, patientId: string): DevUser => ({
  username,
  role: "patient",
  therapist_id: "therapist-demo",
  patient_id: patientId,
  password: "scrypt$16384$8$1$x$y",
  created_at: "2026-12-04T10:00:00Z",
});

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "tb-users-"));
  file = join(dir, "users.json");
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("dev users file", () => {
  it("reads a missing file as no users", async () => {
    await expect(readUsers(file)).resolves.toEqual([]);
  });

  it("adds a user and finds it by username, ignoring case and spaces", async () => {
    await addUser(file, therapist("scrypt$16384$8$1$a$b"));
    await expect(findUser(file, "  Therapist-Demo ")).resolves.toMatchObject({ role: "therapist" });
    await expect(findUser(file, "nobody")).resolves.toBeUndefined();
  });

  it("writes the file readable by its owner only (mode 600)", async () => {
    await addUser(file, therapist("scrypt$16384$8$1$a$b"));
    expect((await stat(file)).mode & 0o777).toBe(0o600);
  });

  it("holds only the hash, never the password", async () => {
    await addUser(file, therapist(await hashPassword("kq7m-2xpt-9hvr")));
    expect(await readFile(file, "utf8")).not.toContain("kq7m-2xpt-9hvr");
  });

  it("refuses a second user with the same username", async () => {
    await addUser(file, patient("p-aaaaaa", "p1"));
    await expect(addUser(file, patient("P-AAAAAA", "p2"))).rejects.toBeInstanceOf(DevUsersError);
  });

  it("refuses a second login for the same patient", async () => {
    await addUser(file, patient("p-aaaaaa", "p1"));
    await expect(addUser(file, patient("p-bbbbbb", "p1"))).rejects.toBeInstanceOf(DevUsersError);
  });

  it("replaces a user's password", async () => {
    await addUser(file, patient("p-aaaaaa", "p1"));
    await setPassword(file, "p-aaaaaa", "scrypt$16384$8$1$new$hash");
    await expect(findUser(file, "p-aaaaaa")).resolves.toMatchObject({ password: "scrypt$16384$8$1$new$hash" });
    await expect(setPassword(file, "p-zzzzzz", "x")).rejects.toBeInstanceOf(DevUsersError);
  });

  it("writes atomically: no temporary file is left behind", async () => {
    await addUser(file, patient("p-aaaaaa", "p1"));
    expect(await readdir(dir)).toEqual(["users.json"]);
  });

  it("keeps both of two writes made at the same time", async () => {
    await Promise.all([addUser(file, patient("p-aaaaaa", "p1")), addUser(file, patient("p-bbbbbb", "p2"))]);
    expect((await readUsers(file)).map((user) => user.username).sort()).toEqual(["p-aaaaaa", "p-bbbbbb"]);
  });

  it("refuses a file that is not a valid users list", async () => {
    await writeFile(file, "{not json");
    await expect(readUsers(file)).rejects.toBeInstanceOf(DevUsersError);
    await writeFile(file, JSON.stringify({ users: [{ username: "x", role: "admin" }] }));
    await expect(readUsers(file)).rejects.toBeInstanceOf(DevUsersError);
  });
});
