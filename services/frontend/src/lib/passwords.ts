// Dev login passwords: scrypt from node:crypto, no package. Only node:crypto here:
// scripts/seed-local.mjs imports this file directly.
import { randomBytes, randomInt, scrypt, timingSafeEqual, type ScryptOptions } from "node:crypto";

const COST = 16384; // N
const BLOCK_SIZE = 8; // r
const PARALLEL = 1; // p
const KEY_LENGTH = 64;
const SALT_LENGTH = 16;
const MAX_COST = 1 << 17; // refuses a stored value that would make one check very slow

// No 0/o and no 1/l/i: easy to read aloud and to type from a note.
const ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789";

function derive(password: string, salt: Buffer, options: ScryptOptions): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, KEY_LENGTH, { ...options, maxmem: 256 * 1024 * 1024 }, (error, key) =>
      error ? reject(error) : resolve(key),
    );
  });
}

/** "scrypt$N$r$p$<salt>$<hash>", base64url. */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(SALT_LENGTH);
  const key = await derive(password, salt, { N: COST, r: BLOCK_SIZE, p: PARALLEL });
  return ["scrypt", COST, BLOCK_SIZE, PARALLEL, salt.toString("base64url"), key.toString("base64url")].join("$");
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parts = stored.split("$");
  if (parts.length !== 6 || parts[0] !== "scrypt") return false;
  const [N, r, p] = parts.slice(1, 4).map(Number);
  const salt = Buffer.from(parts[4], "base64url");
  const expected = Buffer.from(parts[5], "base64url");
  const safe =
    Number.isInteger(N) && N > 1 && N <= MAX_COST && (N & (N - 1)) === 0 && r === BLOCK_SIZE && p === PARALLEL;
  if (!safe || salt.length !== SALT_LENGTH || expected.length !== KEY_LENGTH) return false;
  const key = await derive(password, salt, { N, r, p });
  return timingSafeEqual(key, expected);
}

/** A valid hash of a random password nobody knows: checked for unknown users, so timing reveals nothing. */
export const DUMMY_HASH =
  "scrypt$16384$8$1$AAAAAAAAAAAAAAAAAAAAAA$" + "A".repeat(86);

function pick(length: number): string {
  return Array.from({ length }, () => ALPHABET[randomInt(ALPHABET.length)]).join("");
}

/** A temporary password like "kq7m-2xpt-9hvr". */
export function newPassword(): string {
  return [pick(4), pick(4), pick(4)].join("-");
}

/** A patient username like "p-k7m2qx": no name in it. */
export function newUsername(): string {
  return `p-${pick(6)}`;
}
