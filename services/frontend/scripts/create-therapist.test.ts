import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { readUsers } from "../src/lib/dev-users";
import { verifyPassword } from "../src/lib/passwords";
import { createTherapist } from "./create-therapist.mjs";

let dir: string;
let file: string;
let shown: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "create-therapist-"));
  file = join(dir, "dev-users.json");
  shown = "";
});
afterEach(async () => {
  vi.restoreAllMocks();
  await rm(dir, { recursive: true, force: true });
});

const env = (extra: Record<string, string | undefined> = {}) => ({
  APP_ENV: "dev",
  AUTH_MODE: "dev",
  DEV_USERS_FILE: file,
  ...extra,
});
const create = (options: { env?: Record<string, string | undefined>; args?: string[]; interactive?: boolean } = {}) =>
  createTherapist({
    env: options.env ?? env(),
    args: options.args ?? [],
    interactive: options.interactive ?? true,
    write: (text: string) => {
      shown += text;
    },
  });
const shownPassword = () => /password: (\S+)/.exec(shown)?.[1] ?? "";

describe("create-therapist", () => {
  it("writes one therapist login in the users file format, with a scrypt hash of the shown password", async () => {
    await create();
    const users = await readUsers(file); // strict: the same read as the login
    expect(users).toHaveLength(1);
    expect(users[0]).toMatchObject({ username: "therapist-demo", role: "therapist", therapist_id: "therapist-demo" });
    expect(users[0].password.startsWith("scrypt$")).toBe(true);
    expect(shown).toContain("username: therapist-demo");
    expect(shownPassword().length).toBeGreaterThanOrEqual(12);
    expect(await verifyPassword(shownPassword(), users[0].password)).toBe(true);
    expect(statSync(file).mode & 0o777).toBe(0o600);
  });

  // Named: the password exists only in the terminal session.
  it("shows the password once, and never writes it to a file or a log", async () => {
    const logs = (["log", "info", "warn", "error", "debug"] as const).map((name) => vi.spyOn(console, name));
    await create();
    expect(shown.split(shownPassword())).toHaveLength(2);
    expect(readdirSync(dir)).toEqual(["dev-users.json"]);
    expect(readFileSync(file, "utf8")).not.toContain(shownPassword());
    for (const log of logs) expect(log).not.toHaveBeenCalled();
  });

  // Named: output that is not a terminal is stored somewhere (SSM Run Command, a pipe, a file).
  it("refuses to run without an interactive terminal, and writes nothing", async () => {
    await expect(create({ interactive: false })).rejects.toThrow("interactive terminal");
    expect(shown).toBe("");
    expect(existsSync(file)).toBe(false);
  });

  it("refuses a second run and keeps the first login", async () => {
    await create();
    const first = readFileSync(file, "utf8");
    shown = "";
    await expect(create()).rejects.toThrow("already has a login");
    expect(readFileSync(file, "utf8")).toBe(first);
    expect(shown).toBe("");
  });

  it.each([
    ["APP_ENV", { APP_ENV: "production" }, "must both be dev"],
    ["AUTH_MODE", { AUTH_MODE: "cognito" }, "must both be dev"],
    ["DEV_USERS_FILE", { DEV_USERS_FILE: undefined }, "DEV_USERS_FILE is not set"],
  ])("refuses a wrong %s", async (_, extra, message) => {
    await expect(create({ env: env(extra) })).rejects.toThrow(message);
    expect(existsSync(file)).toBe(false);
  });

  it("takes another therapist id, and refuses an invalid one", async () => {
    await create({ args: ["Therapist-B"] });
    expect((await readUsers(file))[0]).toMatchObject({ username: "therapist-b", therapist_id: "Therapist-B" });
    await expect(create({ args: ["../x"] })).rejects.toThrow("invalid therapist id");
  });

  // The real command line, as `npm run create-therapist` starts it. A spawned process has no terminal.
  it("as a command, refuses piped output with exit code 1", () => {
    const scripts = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).scripts;
    const [command, ...args] = scripts["create-therapist"].split(" ");
    expect(command).toBe("node");
    const result = spawnSync(process.execPath, args, {
      cwd: fileURLToPath(new URL("..", import.meta.url)),
      env: { ...env(), NODE_ENV: "test", PATH: process.env.PATH },
      encoding: "utf8",
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("create-therapist: run it in an interactive terminal");
    expect(result.stdout).toBe("");
    expect(existsSync(file)).toBe(false);
  });

  it("is in the container image, with the two files it imports", () => {
    const dockerfile = readFileSync(new URL("../Dockerfile", import.meta.url), "utf8");
    expect(dockerfile).toMatch(/^COPY --from=build \/app\/scripts\/create-therapist\.mjs \.\/scripts\/$/m);
    expect(dockerfile).toMatch(/^COPY --from=build \/app\/src\/lib\/dev-users\.ts \/app\/src\/lib\/passwords\.ts \.\/src\/lib\/$/m);
  });
});
