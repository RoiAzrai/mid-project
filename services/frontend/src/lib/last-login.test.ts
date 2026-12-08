import { mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Records every rename, so the test can see the write goes through a temporary file.
const renames: Array<[string, string]> = [];
vi.mock("node:fs/promises", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...real,
    rename: async (from: string, to: string) => {
      renames.push([from, to]);
      return real.rename(from, to);
    },
  };
});

const { lastLoginPath, recordLogin } = await import("./last-login");

let dir: string;
let file: string;

beforeEach(async () => {
  renames.length = 0;
  dir = await mkdtemp(join(tmpdir(), "tb-last-"));
  file = join(dir, "last.json");
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

afterEach(async () => {
  vi.restoreAllMocks();
  await rm(dir, { recursive: true, force: true });
});

describe("lastLoginPath", () => {
  it("is next to the users file unless a path is given", () => {
    expect(lastLoginPath("/data/users.json")).toBe("/data/.dev-last-login.json");
    expect(lastLoginPath("/data/users.json", "/elsewhere/last.json")).toBe("/elsewhere/last.json");
  });
});

describe("recordLogin", () => {
  it("returns null on a first login and stores the time", async () => {
    await expect(recordLogin(file, "p-aaaaaa", "2026-12-06T10:00:00Z")).resolves.toBeNull();
    expect(JSON.parse(await readFile(file, "utf8"))).toEqual({ "p-aaaaaa": "2026-12-06T10:00:00Z" });
  });

  it("returns the first time on the second login, then the second on the third", async () => {
    await recordLogin(file, "p-aaaaaa", "2026-12-06T10:00:00Z");
    await expect(recordLogin(file, "p-aaaaaa", "2026-12-06T11:00:00Z")).resolves.toBe("2026-12-06T10:00:00Z");
    await expect(recordLogin(file, "p-aaaaaa", "2026-12-06T12:00:00Z")).resolves.toBe("2026-12-06T11:00:00Z");
  });

  it("keeps other users' times", async () => {
    await recordLogin(file, "p-aaaaaa", "2026-12-06T10:00:00Z");
    await recordLogin(file, "p-bbbbbb", "2026-12-06T11:00:00Z");
    expect(JSON.parse(await readFile(file, "utf8"))).toEqual({
      "p-aaaaaa": "2026-12-06T10:00:00Z",
      "p-bbbbbb": "2026-12-06T11:00:00Z",
    });
  });

  // Named: concurrent logins never lose one another's time.
  it("keeps every user when many log in at the same time", async () => {
    const names = Array.from({ length: 25 }, (_, i) => `p-${i}`);
    await Promise.all(names.map((name) => recordLogin(file, name, "2026-12-06T10:00:00Z")));
    expect(Object.keys(JSON.parse(await readFile(file, "utf8"))).sort()).toEqual([...names].sort());
  });

  // Named: written to a temporary file, then renamed over the real one.
  it("writes a temporary file and renames it, leaving none behind", async () => {
    await recordLogin(file, "p-aaaaaa", "2026-12-06T10:00:00Z");
    expect(renames).toHaveLength(1);
    expect(renames[0][0]).toMatch(/last\.json\.[0-9a-f]+\.tmp$/);
    expect(renames[0][1]).toBe(file);
    expect(await readdir(dir)).toEqual(["last.json"]);
  });

  it("writes the file readable by its owner only (mode 600)", async () => {
    await recordLogin(file, "p-aaaaaa", "2026-12-06T10:00:00Z");
    expect((await stat(file)).mode & 0o777).toBe(0o600);
  });

  // Named: a bad file never blocks a login.
  it("treats a corrupt file as empty and replaces it", async () => {
    await writeFile(file, "{not json");
    await expect(recordLogin(file, "p-aaaaaa", "2026-12-06T10:00:00Z")).resolves.toBeNull();
    expect(JSON.parse(await readFile(file, "utf8"))).toEqual({ "p-aaaaaa": "2026-12-06T10:00:00Z" });
  });

  it("ignores values that are not times", async () => {
    await writeFile(file, JSON.stringify({ "p-aaaaaa": "not a time", "p-bbbbbb": 5 }));
    await expect(recordLogin(file, "p-aaaaaa", "2026-12-06T10:00:00Z")).resolves.toBeNull();
    await expect(recordLogin(file, "p-bbbbbb", "2026-12-06T10:00:00Z")).resolves.toBeNull();
  });

  it("returns normally, without logging a value, when the file cannot be written", async () => {
    const missing = join(dir, "no-such-folder", "last.json");
    await expect(recordLogin(missing, "p-aaaaaa", "2026-12-06T10:00:00Z")).resolves.toBeNull();
    expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toMatch(/p-aaaaaa|2026/);
  });
});
