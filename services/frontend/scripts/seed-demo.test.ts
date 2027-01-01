import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { addUser, readUsers, removeUsers } from "../src/lib/dev-users";
import { verifyPassword } from "../src/lib/passwords";
import { PATIENTS } from "./demo-data.mjs";
import { seedDemo } from "./seed-demo.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
// Wednesday 09-12-2026, 12:00 in Israel.
const NOW = new Date("2026-12-09T10:00:00Z");

let dir: string;
let file: string;
let shown: string;
let services: ReturnType<typeof fakeServices>;

type Slot = { slot_id: string; start_time: string; published: boolean; patient_id?: string; withdrawn?: boolean };

/** Records and appointments in memory, behind the same paths the real ones have. */
function fakeServices() {
  const patients: { patient_id: string; display_name: string; gender?: string }[] = [];
  const slots: Slot[] = [];
  const requests: string[] = [];
  const failing = new Set<string>();
  let next = 0;
  const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
  /** The claims of a token this test signed itself: the middle part is plain base64url JSON. */
  const claims = (token: string) => JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString());

  async function fetch(input: string, init: { method: string; headers: Record<string, string>; body?: string }) {
    const url = new URL(input);
    const key = `${init.method} ${url.host}${url.pathname}`;
    requests.push(key);
    expect(init.headers.Authorization).toMatch(/^Bearer ./);
    if (failing.has(key)) return reply({ detail: "PRIVATE-BODY" }, 500);
    const body = init.body ? JSON.parse(init.body) : undefined;
    if (url.host === "appointments:8001") {
      if (url.pathname === "/slots" && init.method === "GET") {
        const from = Date.parse(url.searchParams.get("from") ?? "1970-01-01T00:00:00Z");
        return reply(slots.filter((slot) => Date.parse(slot.start_time) >= from));
      }
      if (url.pathname === "/slots") {
        if (slots.some((slot) => Date.parse(slot.start_time) === Date.parse(body.start_time))) return reply({}, 409);
        const slot = { slot_id: body.start_time, start_time: body.start_time, published: true };
        slots.push(slot);
        return reply(slot, 201);
      }
      const [, , id, action] = url.pathname.split("/");
      const slot = slots.find((candidate) => candidate.slot_id === id);
      if (!slot) return reply({}, 404);
      if (action === "cancel") {
        if (slot.withdrawn) return reply({}, 409);
        slot.withdrawn = true;
        return reply(slot);
      }
      if (action === "booking") {
        const { "cognito:groups": groups, "custom:patient_id": patientId } = claims(init.headers.Authorization.slice(7));
        if (groups[0] !== "patient") return reply({}, 403);
        if (slot.patient_id || slot.withdrawn) return reply({}, 409);
        slot.patient_id = patientId;
        return reply(slot, 201);
      }
      return reply({}, 404);
    }
    if (url.host !== "records:8002" || url.pathname !== "/patients") return reply({}, 404);
    if (init.method === "GET") return reply(patients);
    const patient = { ...body, patient_id: `id-${++next}` };
    patients.push(patient);
    return reply(patient, 201);
  }
  return { patients, slots, requests, failing, fetch };
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "seed-demo-"));
  file = join(dir, "dev-users.json");
  shown = "";
  services = fakeServices();
});
afterEach(async () => {
  vi.restoreAllMocks();
  await rm(dir, { recursive: true, force: true });
});

const env = (extra: Record<string, string | undefined> = {}) => ({
  APP_ENV: "dev",
  AUTH_MODE: "dev",
  AUTH_ISSUER: "therabrief-dev",
  AUTH_AUDIENCE: "therabrief-dev",
  DEV_JWT_SECRET: "x".repeat(40),
  DEV_USERS_FILE: file,
  RECORDS_URL: "http://records:8002",
  APPOINTMENTS_URL: "http://appointments:8001",
  ...extra,
});
const therapist = () =>
  addUser(file, {
    username: "therapist-demo",
    role: "therapist",
    therapist_id: "therapist-demo",
    display_name: "דמו",
    password: "not-a-real-hash",
    created_at: "2026-12-08T00:00:00Z",
  });
const seed = (options: { env?: Record<string, string | undefined>; interactive?: boolean; now?: Date; args?: string[] } = {}) =>
  seedDemo({
    env: options.env ?? env(),
    args: options.args ?? [],
    interactive: options.interactive ?? true,
    write: (text: string) => {
      shown += text;
    },
    fetch: services.fetch as unknown as typeof fetch,
    now: options.now ?? NOW,
  });
const shownLogins = () =>
  [...shown.matchAll(/^username: (\S+)\s+password: (\S+)/gm)].map(([, username, password]) => ({ username, password }));
const addDays = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const patientLogins = async () => (await readUsers(file)).filter((user) => user.role === "patient");

describe("seed-demo", () => {
  it("creates the five demo patients with gender, two weeks of slots, the bookings and one withdrawal a week", async () => {
    await therapist();
    await seed();
    expect(services.patients.map((p) => [p.display_name, p.gender])).toEqual(PATIENTS.map((p) => [p.display_name, p.gender]));
    expect(services.slots).toHaveLength(2 * 12);
    expect(services.slots.filter((slot) => slot.patient_id)).toHaveLength(2 * 9);
    expect(services.slots.filter((slot) => slot.withdrawn)).toHaveLength(2);
    expect(services.slots.every((slot) => slot.published)).toBe(true);
    expect(services.requests.some((key) => key.includes("/notes"))).toBe(false);

    const logins = await patientLogins();
    expect(logins.map((user) => user.patient_id)).toEqual(services.patients.map((p) => p.patient_id));
    expect(shownLogins()).toHaveLength(PATIENTS.length);
    for (const { username, password } of shownLogins()) {
      expect(password.length).toBeGreaterThanOrEqual(12);
      const user = logins.find((candidate) => candidate.username === username)!;
      expect(user.therapist_id).toBe("therapist-demo");
      expect(await verifyPassword(password, user.password)).toBe(true);
    }
  }, 15000);

  it("books each slot with the patient's own token, at the Israel time of the layout", async () => {
    await therapist();
    await seed();
    const name = (id?: string) => services.patients.find((p) => p.patient_id === id)?.display_name;
    const at = (iso: string) => services.slots.find((slot) => slot.start_time === iso);
    // Sunday 13-12-2026 09:00 in Israel is 07:00 UTC (UTC+2 in winter).
    expect(name(at("2026-12-13T09:00:00+02:00")!.patient_id)).toBe("תמר שטרן");
    expect(name(at("2026-12-14T10:00:00+02:00")!.patient_id)).toBe("מיכל אברהם");
    expect(at("2026-12-13T14:00:00+02:00")!.patient_id).toBeUndefined();
    expect(at("2026-12-17T11:00:00+02:00")!.withdrawn).toBe(true);
  });

  it("week 2 rotates the patients so no day repeats week 1", async () => {
    await therapist();
    await seed();
    const dayNames = (date: string) =>
      services.slots
        .filter((slot) => slot.start_time.startsWith(date) && slot.patient_id)
        .map((slot) => services.patients.find((p) => p.patient_id === slot.patient_id)!.display_name)
        .sort();
    for (let day = 0; day < 5; day++) {
      const first = addDays("2026-12-13", day);
      const second = addDays("2026-12-13", day + 7);
      expect(dayNames(second)).not.toEqual(dayNames(first));
    }
  });

  it("takes --start-date, a Sunday, and refuses anything else before any request", async () => {
    await therapist();
    await seed({ args: ["--start-date=2026-12-20"] });
    expect(services.slots[0].start_time.slice(0, 10)).toBe("2026-12-20");
    expect(services.slots.at(-1)!.start_time.slice(0, 10)).toBe("2026-12-31");
  });

  it.each([
    [["--start-date", "2026-12-14"], "must be a Sunday"],
    [["--start-date", "2026-02-30"], "YYYY-MM-DD"],
    [["--start-date"], "YYYY-MM-DD"],
    [["--start-date", "13/12/2026"], "YYYY-MM-DD"],
    [["therapist-demo", "another"], "too many arguments"],
  ])("refuses the arguments %j", async (args, message) => {
    await therapist();
    await expect(seed({ args })).rejects.toThrow(message);
    expect(services.requests).toEqual([]);
  });

  it("refuses a slot in the past before any request", async () => {
    await therapist();
    // Sunday 09:00 Israel has passed by 10:00 UTC on that day.
    await expect(seed({ now: new Date("2026-12-13T10:00:00Z") })).rejects.toThrow("refusing to seed a slot in the past: 2026-12-13 09:00");
    expect(services.requests).toEqual([]);
    expect(await patientLogins()).toEqual([]);
  });

  // Named: the passwords exist only in the terminal session.
  it("shows each password once, and never writes one to a file or a log", async () => {
    const logs = (["log", "info", "warn", "error", "debug"] as const).map((name) => vi.spyOn(console, name));
    await therapist();
    await seed();
    expect(readdirSync(dir)).toEqual(["dev-users.json"]);
    for (const { password } of shownLogins()) {
      expect(shown.split(password)).toHaveLength(2);
      expect(readFileSync(file, "utf8")).not.toContain(password);
    }
    for (const log of logs) expect(log).not.toHaveBeenCalled();
  });

  // Named: output that is not a terminal is stored somewhere (SSM Run Command, a pipe, a file).
  it("refuses to run without an interactive terminal, before any request", async () => {
    await therapist();
    await expect(seed({ interactive: false })).rejects.toThrow("interactive terminal");
    expect(services.requests).toEqual([]);
    expect(await patientLogins()).toEqual([]);
  });

  it.each([
    ["APP_ENV", { APP_ENV: "production" }, "must both be dev"],
    ["AUTH_MODE", { AUTH_MODE: "cognito" }, "add each patient in the app"],
    ["secret", { DEV_JWT_SECRET: "short" }, "DEV_JWT_SECRET"],
    ["users file", { DEV_USERS_FILE: undefined }, "DEV_USERS_FILE"],
  ])("refuses a wrong %s before any request", async (_, extra, message) => {
    await therapist();
    await expect(seed({ env: env(extra) })).rejects.toThrow(message);
    expect(services.requests).toEqual([]);
  });

  // Named: it writes only to the two containers beside it, never to another address.
  it.each([
    ["RECORDS_URL", "http://localhost:8002"],
    ["RECORDS_URL", "https://records.example.com"],
    ["RECORDS_URL", "http://records.example.com:8002"],
    ["RECORDS_URL", "http://user@records:8002"],
    ["RECORDS_URL", "http://appointments:8001"],
    ["APPOINTMENTS_URL", "http://127.0.0.1:8001"],
    ["APPOINTMENTS_URL", "not a url"],
    ["APPOINTMENTS_URL", undefined],
  ])("refuses %s = %s before any request", async (key, value) => {
    await therapist();
    await expect(seed({ env: env({ [key]: value }) })).rejects.toThrow("records and appointments services");
    expect(services.requests).toEqual([]);
  });

  it("needs the therapist's login first", async () => {
    await expect(seed()).rejects.toThrow("create-therapist");
    expect(services.requests).toEqual([]);
    expect(existsSync(file)).toBe(false);
  });

  it("can run again: nothing is duplicated, and existing logins keep their password", async () => {
    await therapist();
    await seed();
    const users = readFileSync(file, "utf8");
    const counts = [services.patients.length, services.slots.length, services.slots.filter((s) => s.patient_id).length];
    shown = "";
    // Two days later: the same slots are still there, so nothing new is created or booked again.
    await seed({ now: new Date("2026-12-11T10:00:00Z") });
    expect([services.patients.length, services.slots.length, services.slots.filter((s) => s.patient_id).length]).toEqual(counts);
    expect(readFileSync(file, "utf8")).toBe(users);
    expect(shownLogins()).toEqual([]);
    expect(shown).not.toContain("password:");
    expect(shown.match(/already has a login, password unchanged/g)).toHaveLength(PATIENTS.length);
  });

  it("after a partial run, creates and shows only the missing login", async () => {
    await therapist();
    await seed();
    const [first] = await patientLogins();
    await removeUsers(file, (user) => user.username === first.username);
    shown = "";
    await seed();
    expect(services.patients).toHaveLength(PATIENTS.length);
    expect(shownLogins()).toHaveLength(1);
    expect((await patientLogins()).filter((user) => user.patient_id === first.patient_id)).toHaveLength(1);
  });

  it("stops on a service error with the status only, never the response body", async () => {
    await therapist();
    services.failing.add("GET records:8002/patients");
    const error = await seed().catch((caught: Error) => caught);
    expect((error as Error).message).toBe("GET patients: HTTP 500");
    expect(await patientLogins()).toEqual([]);
  });

  // The real command line, as `npm run seed-demo` starts it. A spawned process has no terminal.
  it("as a command, refuses piped output with exit code 1", () => {
    const scripts = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")).scripts;
    const [command, ...args] = scripts["seed-demo"].split(" ");
    expect(command).toBe("node");
    const result = spawnSync(process.execPath, args, {
      cwd: ROOT,
      env: { ...env(), NODE_ENV: "test", PATH: process.env.PATH },
      encoding: "utf8",
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("seed-demo: run it in an interactive terminal");
    expect(result.stdout).toBe("");
  });

  it("is in the container image, with every file it imports", () => {
    const copied = [...readFileSync(join(ROOT, "Dockerfile"), "utf8").matchAll(/^COPY --from=build (.+) \S+$/gm)]
      .flatMap(([, sources]) => sources.split(" "))
      .map((source) => source.replace("/app/", ""));
    const needed = new Set<string>();
    const walk = (path: string) => {
      if (needed.has(path)) return;
      needed.add(path);
      // `import type` lines are removed before Node runs the file, so they need no copy.
      for (const [, from] of readFileSync(join(ROOT, path), "utf8").matchAll(/^import (?!type )[^;]*?from "(\.[^"]+)";/gm)) {
        walk(relative(ROOT, resolve(ROOT, dirname(path), from)));
      }
    };
    walk("scripts/seed-demo.mjs");
    walk("scripts/create-therapist.mjs");
    walk("scripts/prune-demo-users.mjs");
    expect(needed.size).toBeGreaterThanOrEqual(7); // seed-notes.mjs is no longer imported
    expect(copied).toEqual(expect.arrayContaining([...needed]));
  });
});
