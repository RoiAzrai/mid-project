import { describe, expect, it, vi } from "vitest";

import { DUMMY_HASH, hashPassword, newPassword, newUsername, verifyPassword } from "./passwords";

// scrypt is slow on purpose (about 0.1 to 0.7 s per check, depending on the machine).
vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });

// No 0/o, 1/l/i: easy to read aloud and to type from a note.
const SAFE = "[a-hjkmnp-z2-9]";

describe("hashPassword / verifyPassword (scrypt)", () => {
  it("stores the scrypt parameters, a salt and the hash, never the password", async () => {
    const stored = await hashPassword("kq7m-2xpt-9hvr");
    expect(stored).toMatch(/^scrypt\$16384\$8\$1\$[A-Za-z0-9_-]{22}\$[A-Za-z0-9_-]{86}$/);
    expect(stored).not.toContain("kq7m");
  });

  it("accepts the right password and refuses a wrong one", async () => {
    const stored = await hashPassword("kq7m-2xpt-9hvr");
    await expect(verifyPassword("kq7m-2xpt-9hvr", stored)).resolves.toBe(true);
    await expect(verifyPassword("kq7m-2xpt-9hvs", stored)).resolves.toBe(false);
    await expect(verifyPassword("", stored)).resolves.toBe(false);
  });

  it("salts every hash", async () => {
    expect(await hashPassword("same")).not.toBe(await hashPassword("same"));
  });

  it.each(["", "plain", "scrypt$16384$8$1$salt", "bcrypt$1$2$3$a$b", "scrypt$99999999$8$1$AAAA$BBBB"])(
    "refuses a malformed or unsafe stored value %j without throwing",
    async (stored) => {
      await expect(verifyPassword("x", stored)).resolves.toBe(false);
    },
  );

  it("has a dummy hash that matches no password, for unknown users", async () => {
    await expect(verifyPassword("", DUMMY_HASH)).resolves.toBe(false);
    await expect(verifyPassword("password", DUMMY_HASH)).resolves.toBe(false);
  });
});

describe("generated credentials", () => {
  it("makes temporary passwords like kq7m-2xpt-9hvr, all different", () => {
    const passwords = new Set(Array.from({ length: 50 }, newPassword));
    expect(passwords.size).toBe(50);
    for (const password of passwords) expect(password).toMatch(new RegExp(`^${SAFE}{4}-${SAFE}{4}-${SAFE}{4}$`));
  });

  it("makes patient usernames p- plus 6 characters", () => {
    for (let i = 0; i < 50; i++) expect(newUsername()).toMatch(new RegExp(`^p-${SAFE}{6}$`));
  });
});
