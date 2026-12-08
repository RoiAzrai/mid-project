import { mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { addUser, DevUsersError, findTherapist, findUser, isOrphan, readUsers, removeUsers, setPassword, upsertUser, type DevUser } from "./dev-users";
import { hashPassword } from "./passwords";

// scrypt is slow on purpose (about 0.1 to 0.7 s per check, depending on the machine).
vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });

let dir: string;
let file: string;

const therapist = (password: string): DevUser => ({
  username: "therapist-demo",
  role: "therapist",
  therapist_id: "therapist-demo",
  display_name: "ד״ר דנה דמו",
  password,
  created_at: "2026-12-04T10:00:00Z",
});
const patient = (username: string, patientId: string): DevUser => ({
  username,
  role: "patient",
  therapist_id: "therapist-demo",
  patient_id: patientId,
  display_name: "נועה דמו",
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

describe("display names (S1)", () => {
  const legacy = { users: [{ ...patient("p-aaaaaa", "p1"), display_name: undefined }] };

  // Named: an older file with no display_name fails with the way to repair it, never silently.
  it("refuses a user with no display_name and says to run the seed with --reset", async () => {
    await writeFile(file, JSON.stringify(legacy));
    await expect(readUsers(file)).rejects.toThrow(/display_name.*seed:local -- --reset/);
    await expect(findUser(file, "p-aaaaaa")).rejects.toBeInstanceOf(DevUsersError);
  });

  it("refuses an empty display_name", async () => {
    await writeFile(file, JSON.stringify({ users: [{ ...patient("p-aaaaaa", "p1"), display_name: "" }] }));
    await expect(readUsers(file)).rejects.toBeInstanceOf(DevUsersError);
  });

  it("lets the seed read an older file, so --reset can repair it", async () => {
    await writeFile(file, JSON.stringify(legacy));
    await expect(readUsers(file, { allowMissingNames: true })).resolves.toHaveLength(1);
  });

  it("replaces a user, giving it a name, or adds it", async () => {
    await writeFile(file, JSON.stringify(legacy));
    await upsertUser(file, patient("p-aaaaaa", "p1"));
    await upsertUser(file, patient("p-bbbbbb", "p2"));
    const users = await readUsers(file);
    expect(users.map((user) => user.username).sort()).toEqual(["p-aaaaaa", "p-bbbbbb"]);
    expect(users.every((user) => user.display_name === "נועה דמו")).toBe(true);
  });

  it("finds a therapist's own login by therapist id, not a patient of theirs", async () => {
    await addUser(file, patient("p-aaaaaa", "p1"));
    await addUser(file, therapist("scrypt$16384$8$1$a$b"));
    await expect(findTherapist(file, "therapist-demo")).resolves.toMatchObject({ display_name: "ד״ר דנה דמו" });
    await expect(findTherapist(file, "someone-else")).resolves.toBeUndefined();
  });
});

describe("orphans, removed by seed:local -- --reset", () => {
  const known = new Set(["p1"]);
  const nameless = (username: string, patientId: string): DevUser => ({ ...patient(username, patientId), display_name: "" });
  const other = (username: string, patientId: string): DevUser => ({ ...patient(username, patientId), therapist_id: "t-other" });

  it("is a user with no display_name, whoever's it is", () => {
    expect(isOrphan(nameless("p-aaaaaa", "p1"), "therapist-demo", known)).toBe(true);
    expect(isOrphan({ ...other("p-bbbbbb", "p9"), display_name: "" }, "therapist-demo", known)).toBe(true);
  });

  it("is a patient login of this therapist whose patient no longer exists", () => {
    expect(isOrphan(patient("p-aaaaaa", "gone"), "therapist-demo", known)).toBe(true);
  });

  it("keeps a named patient who still exists, the therapist, and another therapist's named patient", () => {
    expect(isOrphan(patient("p-aaaaaa", "p1"), "therapist-demo", known)).toBe(false);
    expect(isOrphan(therapist("x"), "therapist-demo", known)).toBe(false);
    expect(isOrphan(other("p-bbbbbb", "p9"), "therapist-demo", known)).toBe(false);
  });

  // Named: with only orphans removed, a file the strict login refused is valid again.
  it("removes the orphans from the file and reports how many, leaving a file login accepts", async () => {
    await writeFile(
      file,
      JSON.stringify({
        users: [patient("p-aaaaaa", "p1"), nameless("p-bbbbbb", "p2"), patient("p-cccccc", "gone"), other("p-dddddd", "p9")],
      }),
    );
    await expect(readUsers(file)).rejects.toBeInstanceOf(DevUsersError);
    const removed = await removeUsers(file, (user) => isOrphan(user, "therapist-demo", known));
    expect(removed).toBe(2);
    expect((await readUsers(file)).map((user) => user.username).sort()).toEqual(["p-aaaaaa", "p-dddddd"]);
  });
});
