// Synthetic demo data and patient logins on the instance (deploy/README.md). Run it in an interactive SSM
// session, inside the frontend container, after create-therapist:
//   npm run --silent seed-demo                  therapist-demo
//   npm run --silent seed-demo -- <therapist id>
// Through the service APIs: the 3 demo patients, 3 notes each (2 published), 6 published slots and a login
// for each patient. Safe to run again: a patient is matched by name, notes go only to a patient who has
// none, slots are added only when there is no future slot, and an existing login keeps its password.
// A new password is shown in that terminal and nowhere else: not in a file or a log. It refuses to run
// without a terminal, outside dev, or against any address but the records and appointments containers.
// (seed-local.mjs is the LOCAL stack's seed: it keeps passwords in a file and accepts localhost only.)
import { fileURLToPath } from "node:url";

import { addUser, readUsers } from "../src/lib/dev-users.ts";
import { hashPassword, newPassword, newUsername } from "../src/lib/passwords.ts";
import { zonedToIso } from "../src/lib/time.ts";
import { signToken } from "../src/lib/tokens.ts";
import { PATIENTS } from "./demo-data.mjs";
import { seedDemoNotes } from "./seed-notes.mjs";

const SLOT_DAYS = 3;
const SLOT_TIMES = ["09:00", "11:00"];

/** Plain HTTP to the Compose service of that name, with no user in the address. */
function isService(url, name) {
  try {
    const { protocol, hostname, username, password } = new URL(url);
    return protocol === "http:" && hostname === name && !username && !password;
  } catch {
    return false;
  }
}

const addDays = (date, days) => new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

/** The start times for the next Sunday-to-Thursday days after today. */
function slotTimes(now, timeZone) {
  const today = now.toLocaleDateString("en-CA", { timeZone });
  const times = [];
  for (let offset = 1, days = 0; days < SLOT_DAYS; offset++) {
    const date = addDays(today, offset);
    if (new Date(`${date}T12:00:00Z`).getUTCDay() > 4) continue;
    days++;
    times.push(...SLOT_TIMES.map((time) => zonedToIso(date, time, timeZone)));
  }
  return times;
}

export async function seedDemo({ env, args, interactive, write, fetch = globalThis.fetch, now = new Date() }) {
  if (!interactive) throw new Error("run it in an interactive terminal: it shows passwords");
  if (env.APP_ENV !== "dev" || env.AUTH_MODE !== "dev") throw new Error("APP_ENV and AUTH_MODE must both be dev");
  if (!isService(env.RECORDS_URL, "records") || !isService(env.APPOINTMENTS_URL, "appointments")) {
    throw new Error("RECORDS_URL and APPOINTMENTS_URL must be the records and appointments services");
  }
  if ((env.DEV_JWT_SECRET ?? "").length < 32) throw new Error("DEV_JWT_SECRET is missing or shorter than 32 characters");
  const file = env.DEV_USERS_FILE;
  if (!file) throw new Error("DEV_USERS_FILE is not set");
  const therapistId = args[0] ?? "therapist-demo";
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(therapistId)) throw new Error("invalid therapist id");
  const users = await readUsers(file);
  if (!users.some((user) => user.role === "therapist" && user.therapist_id === therapistId)) {
    throw new Error("this therapist has no login: run create-therapist first");
  }

  const settings = { issuer: env.AUTH_ISSUER, audience: env.AUTH_AUDIENCE, secret: env.DEV_JWT_SECRET, ttlMinutes: 10 };
  const token = signToken({ role: "therapist", therapistId }, settings);
  const timeoutMs = Number(env.SERVICE_TIMEOUT_SECONDS ?? 10) * 1000;

  async function call(base, path, method = "GET", body) {
    const response = await fetch(`${base}${path}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, ...(body ? { "Content-Type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      redirect: "error",
      signal: AbortSignal.timeout(timeoutMs),
    });
    // Only the status: a response body may hold patient text.
    if (!response.ok) {
      throw Object.assign(new Error(`${method} ${path.split(/[/?]/)[1]}: HTTP ${response.status}`), { status: response.status });
    }
    return response.json();
  }
  const records = (path, method, body) => call(env.RECORDS_URL, path, method, body);
  const appointments = (path, method, body) => call(env.APPOINTMENTS_URL, path, method, body);

  const existing = await records("/patients");
  const patients = [];
  let created = 0;
  for (const demo of PATIENTS) {
    let patient = existing.find((other) => other.display_name === demo.display_name);
    if (!patient) {
      patient = await records("/patients", "POST", demo);
      created++;
    }
    patients.push(patient);
  }
  const { seeded } = await seedDemoNotes(patients, records);

  let slots = 0;
  const upcoming = await appointments(`/slots?${new URLSearchParams({ from: now.toISOString() })}`);
  if (upcoming.length === 0) {
    for (const start_time of slotTimes(now, env.APP_TIME_ZONE ?? "Asia/Jerusalem")) {
      try {
        await appointments("/slots", "POST", { start_time, published: true });
        slots++;
      } catch (error) {
        if (error.status !== 409) throw error; // 409: a slot already exists at that time
      }
    }
  }
  write(`${created} new patients, demo notes for ${seeded}, ${slots} new slots.\n`);

  // Last, and each one shown as soon as it is stored, so a failure never hides a stored password.
  const taken = new Set(users.map((user) => user.username));
  let logins = 0;
  for (const patient of patients) {
    const login = users.find((user) => user.patient_id === patient.patient_id);
    if (login) {
      write(`username: ${login.username}  (${patient.display_name}) already has a login, password unchanged\n`);
      continue;
    }
    let username = newUsername();
    while (taken.has(username)) username = newUsername();
    taken.add(username);
    const password = newPassword();
    await addUser(file, {
      username,
      role: "patient",
      therapist_id: therapistId,
      patient_id: patient.patient_id,
      display_name: patient.display_name,
      password: await hashPassword(password),
      created_at: now.toISOString().replace(/\.\d{3}Z$/, "Z"),
    });
    write(`username: ${username}  password: ${password}  (${patient.display_name})\n`);
    logins++;
  }
  if (logins > 0) write("Write the passwords down now: they are not stored and will not be shown again.\n");
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    await seedDemo({
      env: process.env,
      args: process.argv.slice(2),
      interactive: Boolean(process.stdout.isTTY),
      write: (text) => process.stdout.write(text),
    });
  } catch (error) {
    console.error(`seed-demo: ${error.message}`);
    process.exit(1);
  }
}
