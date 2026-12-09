import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { addUser, readUsers } from "../src/lib/dev-users";
import { THERAPIST_NAME } from "./demo-data.mjs";
import { pruneDemoUsers } from "./prune-demo-users.mjs";

let dir: string;
let file: string;
let shown: string;
const write = (text: string) => {
  shown += text;
};
const HASH = "scrypt$not-a-real-hash-0123456789";

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "prune-users-"));
  file = join(dir, "dev-users.json");
  shown = "";
  await addUser(file, {
    username: "therapist-demo",
    role: "therapist",
    therapist_id: "therapist-demo",
    display_name: "ד״ר דנה דמו",
    password: HASH,
    created_at: "2026-12-08T00:00:00Z",
  });
  await addUser(file, {
    username: "patient-one",
    role: "patient",
    therapist_id: "therapist-demo",
    patient_id: "p1",
    display_name: "נועה דמו",
    password: HASH,
    created_at: "2026-12-08T00:00:00Z",
  });
  await addUser(file, {
    username: "patient-two",
    role: "patient",
    therapist_id: "therapist-demo",
    patient_id: "p2",
    display_name: "איתי דמו",
    password: HASH,
    created_at: "2026-12-08T00:00:00Z",
  });
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("prune-demo-users", () => {
  it("a dry run prints the changes and writes nothing", async () => {
    const before = await readFile(file, "utf8");
    const result = await pruneDemoUsers({ file, write });
    expect(result).toEqual({ renamed: true, removed: 0 });
    expect(shown).toContain(`"ד״ר דנה דמו" -> "${THERAPIST_NAME}"`);
    expect(shown).toContain("remove patient login patient-one");
    expect(shown).toContain("remove patient login patient-two");
    expect(shown).toContain("dry run");
    expect(await readFile(file, "utf8")).toBe(before);
  });

  it("with apply, renames the therapist, keeps her username and id, and removes every patient login", async () => {
    await pruneDemoUsers({ file, apply: true, write });
    const users = await readUsers(file);
    expect(users).toHaveLength(1);
    expect(users[0]).toMatchObject({
      username: "therapist-demo",
      role: "therapist",
      therapist_id: "therapist-demo",
      display_name: THERAPIST_NAME,
    });
    expect(shown).toContain("done: 2 patient logins removed");
  });

  it("never prints a password or a password hash", async () => {
    await pruneDemoUsers({ file, apply: true, write });
    await pruneDemoUsers({ file, write }); // the dry run on the result too
    expect(shown).not.toContain(HASH);
    expect(shown).not.toContain("scrypt");
  });

  it("a second run changes nothing", async () => {
    await pruneDemoUsers({ file, apply: true, write });
    shown = "";
    const result = await pruneDemoUsers({ file, apply: true, write });
    expect(result).toEqual({ renamed: false, removed: 0 });
    expect(shown).toContain("nothing to change");
  });

  it("refuses a file with no demo therapist, and writes nothing", async () => {
    await rm(file);
    await addUser(file, {
      username: "patient-only",
      role: "patient",
      therapist_id: "therapist-demo",
      patient_id: "p9",
      display_name: "שירה דמו",
      password: HASH,
      created_at: "2026-12-08T00:00:00Z",
    });
    await expect(pruneDemoUsers({ file, apply: true, write })).rejects.toThrow("no therapist login");
    expect((await readUsers(file)).map((user) => user.username)).toEqual(["patient-only"]);
  });
});
