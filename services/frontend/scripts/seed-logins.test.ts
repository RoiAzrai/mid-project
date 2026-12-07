import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { loginSummary, planLogins } from "./seed-logins.mjs";

// Fake values, made up for these tests only.
const THERAPIST_PASS = "aaaa-bbbb-cccc";
const PATIENT_PASS = "dddd-eeee-ffff";
const FILE = `# header\ntherapist-demo\t${THERAPIST_PASS}\tמטפל/ת\np-abc234\t${PATIENT_PASS}\tנועה דמו\n`;
const PATIENT = { patient_id: "new-id", display_name: "נועה דמו" };

type Users = { username: string; role: string; therapist_id: string; patient_id?: string }[];
function plan(credentials: string, { users = [] as Users, patients = [PATIENT] } = {}) {
  let passwords = 0;
  let names = 0;
  return planLogins({
    credentials,
    users,
    therapistId: "therapist-demo",
    therapistName: "דנה דמו",
    patients,
    newPassword: () => `generated-pw-${++passwords}`,
    newUsername: () => `p-new${++names}`,
  });
}
const pairs = (result: ReturnType<typeof plan>) => result.logins.map(({ user, password }) => [user.username, password]);

describe("demo logins", () => {
  it("reuses both entries of a complete file, and leaves the file unchanged", () => {
    const first = plan(plan("").credentials);
    const again = plan(first.credentials);
    expect(again.credentials).toBe(first.credentials);
    expect(pairs(plan(FILE))).toEqual([
      ["therapist-demo", THERAPIST_PASS],
      ["p-abc234", PATIENT_PASS],
    ]);
    expect(plan(FILE).generated).toBe(0);
  });

  it("generates both when there is no file, and writes them", () => {
    const result = plan("");
    expect(pairs(result)).toEqual([
      ["therapist-demo", "generated-pw-1"],
      ["p-new1", "generated-pw-2"],
    ]);
    expect(result.generated).toBe(2);
    expect(result.credentials).toContain("therapist-demo\tgenerated-pw-1\t");
    expect(result.credentials).toContain("p-new1\tgenerated-pw-2\tנועה דמו");
  });

  it.each([
    ["therapist", `p-abc234\t${PATIENT_PASS}\tנועה דמו\n`, ["generated-pw-1", PATIENT_PASS]],
    ["patient", `therapist-demo\t${THERAPIST_PASS}\tמטפל/ת\n`, [THERAPIST_PASS, "generated-pw-1"]],
  ])("keeps the valid entry and generates only the missing %s", (_, file, passwords) => {
    const result = plan(file);
    expect(result.logins.map((login) => login.password)).toEqual(passwords);
    expect(result.generated).toBe(1);
  });

  it("replaces a weak or broken entry only", () => {
    const result = plan(`therapist-demo\tshort\tמטפל/ת\np-abc234\t${PATIENT_PASS}\tנועה דמו\nnot a line\n`);
    expect(result.logins.map((login) => login.password)).toEqual(["generated-pw-1", PATIENT_PASS]);
  });

  // The local store is in memory: after a restart the same patient has a new id.
  it("keeps the username and password when the patient's record id changes", () => {
    const users = [{ username: "p-abc234", role: "patient", therapist_id: "therapist-demo", patient_id: "old-id" }];
    for (const result of [plan(FILE, { users }), plan(FILE)]) {
      const [, patient] = result.logins;
      expect(patient.user).toMatchObject({ username: "p-abc234", patient_id: "new-id", role: "patient" });
      expect(patient.password).toBe(PATIENT_PASS);
    }
  });

  it("keeps a patient's current username over an older one with the same name", () => {
    const file = `${FILE}p-cur567\tgggg-hhhh-jjjj\tנועה דמו\n`;
    const users = [{ username: "p-abc234", role: "patient", therapist_id: "therapist-demo", patient_id: "new-id" }];
    expect(plan(file, { users }).logins[1].user.username).toBe("p-abc234");
  });

  it("never gives one login to two patients, or takes another therapist's", () => {
    const twins = [PATIENT, { patient_id: "second", display_name: "נועה דמו" }];
    const names = plan(FILE, { patients: twins }).logins.map((login) => login.user.username);
    expect(new Set(names).size).toBe(3);
    const users = [{ username: "p-abc234", role: "patient", therapist_id: "other", patient_id: "x" }];
    expect(plan(FILE, { users }).logins[1].user.username).toBe("p-new1");
  });

  // Named: the console never shows a password, only where the file is.
  it("prints no password, only the path of the file", () => {
    for (const result of [plan(""), plan(FILE)]) {
      const output = loginSummary(result, "services/frontend/.demo-credentials.txt");
      expect(output).toContain("services/frontend/.demo-credentials.txt");
      for (const { password, user } of result.logins) {
        expect(output).not.toContain(password);
        expect(output).not.toContain(user.username);
      }
    }
    const script = readFileSync(new URL("./seed-local.mjs", import.meta.url), "utf8");
    expect(script).not.toMatch(/console\.\w+\([^\n]*(password|credentials\b|entry\.|logins\b)/);
  });
});
