// Synthetic demo data and patient logins on the instance (deploy/README.md). Run it in an interactive SSM
// session, inside the frontend container, after create-therapist:
//   npm run --silent seed-demo                                    therapist-demo, from 2026-12-13
//   npm run --silent seed-demo -- <therapist id> --start-date 2026-12-20
// Through the service APIs: the 5 demo patients (with gender), two weeks of 50-minute slots from the start
// date (a Sunday) in the layout of WEEK in demo-data.mjs, the bookings made by each patient's own token,
// one withdrawn slot a week, and a login for each patient. No notes, recordings or summaries. Safe to run
// again: a patient is matched by name, a slot by its time, and a slot that already exists or is already
// booked or withdrawn is left alone. A slot in the past is refused before anything is sent.
// A new password is shown in that terminal and nowhere else: not in a file or a log. It refuses to run
// without a terminal, outside dev, with AUTH_MODE=cognito (patients are then added in the app), or against any address but the records and appointments containers.
// (seed-local.mjs is the LOCAL stack's seed: it keeps passwords in a file and accepts localhost only.)
import { fileURLToPath } from "node:url";

import { addUser, readUsers } from "../src/lib/dev-users.ts";
import { hashPassword, newPassword, newUsername } from "../src/lib/passwords.ts";
import { zonedToIso } from "../src/lib/time.ts";
import { signToken } from "../src/lib/tokens.ts";
import { PATIENTS, WEEK } from "./demo-data.mjs";

const DEFAULT_START = "2026-12-13";
const WEEKS = 2;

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

/** The therapist id and the start date (a Sunday), from `[<therapist id>] [--start-date YYYY-MM-DD]`. */
export function parseArgs(args) {
  let therapistId;
  let startDate = DEFAULT_START;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--start-date" || arg.startsWith("--start-date=")) {
      const value = arg === "--start-date" ? args[++i] : arg.slice("--start-date=".length);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(value ?? "") || addDays(value, 0) !== value) {
        throw new Error("--start-date must be a date: YYYY-MM-DD");
      }
      if (new Date(`${value}T12:00:00Z`).getUTCDay() !== 0) throw new Error("--start-date must be a Sunday");
      startDate = value;
    } else if (therapistId === undefined) {
      therapistId = arg;
    } else {
      throw new Error("too many arguments: expected a therapist id and an optional --start-date");
    }
  }
  return { therapistId: therapistId ?? "therapist-demo", startDate };
}

// Week 2 gives each patient the next patient's slot, so no row repeats week 1.
const NEXT_PATIENT = new Map(PATIENTS.map((patient, i) => [patient.display_name, PATIENTS[(i + 1) % PATIENTS.length].display_name]));

/** Every slot of both weeks, in order, with its start as an ISO time with offset. */
export function buildPlan(startDate, timeZone) {
  const plan = [];
  for (let week = 0; week < WEEKS; week++) {
    for (const { day, slots } of WEEK) {
      const date = addDays(startDate, week * 7 + day);
      for (const slot of slots) {
        const start_time = zonedToIso(date, slot.time, timeZone);
        if (start_time === null) throw new Error(`no time ${slot.time} on ${date} in ${timeZone}`);
        const patient = slot.patient === undefined || week === 0 ? slot.patient : NEXT_PATIENT.get(slot.patient);
        plan.push({ date, time: slot.time, start_time, patient, cancelled: slot.cancelled === true });
      }
    }
  }
  return plan;
}

export async function seedDemo({ env, args, interactive, write, fetch = globalThis.fetch, now = new Date() }) {
  if (!interactive) throw new Error("run it in an interactive terminal: it shows passwords");
  if (env.AUTH_MODE === "cognito") {
    // It works with tokens it signs itself, and only Cognito can sign one now.
    throw new Error("AUTH_MODE is cognito: this script works with the dev login only. Sign in as the therapist and add each patient in the app");
  }
  if (env.APP_ENV !== "dev" || env.AUTH_MODE !== "dev") throw new Error("APP_ENV and AUTH_MODE must both be dev");
  if (!isService(env.RECORDS_URL, "records") || !isService(env.APPOINTMENTS_URL, "appointments")) {
    throw new Error("RECORDS_URL and APPOINTMENTS_URL must be the records and appointments services");
  }
  if ((env.DEV_JWT_SECRET ?? "").length < 32) throw new Error("DEV_JWT_SECRET is missing or shorter than 32 characters");
  const file = env.DEV_USERS_FILE;
  if (!file) throw new Error("DEV_USERS_FILE is not set");
  const { therapistId, startDate } = parseArgs(args);
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(therapistId)) throw new Error("invalid therapist id");
  const users = await readUsers(file);
  if (!users.some((user) => user.role === "therapist" && user.therapist_id === therapistId)) {
    throw new Error("this therapist has no login: run create-therapist first");
  }

  const timeZone = env.APP_TIME_ZONE ?? "Asia/Jerusalem";
  const plan = buildPlan(startDate, timeZone);
  for (const item of plan) {
    if (Date.parse(item.start_time) <= now.getTime()) {
      throw new Error(`refusing to seed a slot in the past: ${item.date} ${item.time}`);
    }
  }

  const settings = { issuer: env.AUTH_ISSUER, audience: env.AUTH_AUDIENCE, secret: env.DEV_JWT_SECRET, ttlMinutes: 10 };
  const token = signToken({ role: "therapist", therapistId }, settings);
  const patientToken = (patient) => signToken({ role: "patient", therapistId, patientId: patient.patient_id }, settings);
  const timeoutMs = Number(env.SERVICE_TIMEOUT_SECONDS ?? 10) * 1000;

  async function call(base, path, method = "GET", body, bearer = token) {
    const response = await fetch(`${base}${path}`, {
      method,
      headers: { Authorization: `Bearer ${bearer}`, ...(body ? { "Content-Type": "application/json" } : {}) },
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
  const appointments = (path, method, body, bearer) => call(env.APPOINTMENTS_URL, path, method, body, bearer);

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

  const listed = await appointments(`/slots?${new URLSearchParams({ from: plan[0].start_time })}`);
  const slotByTime = new Map(listed.map((slot) => [Date.parse(slot.start_time), slot]));
  let slotsCreated = 0;
  let booked = 0;
  let withdrawn = 0;
  for (const item of plan) {
    let slot = slotByTime.get(Date.parse(item.start_time));
    if (!slot) {
      slot = await appointments("/slots", "POST", { start_time: item.start_time, published: true });
      slotsCreated++;
    }
    // 409: already withdrawn, or already booked (a re-run). Anything else is a real error.
    try {
      if (item.cancelled) {
        await appointments(`/slots/${slot.slot_id}/cancel`, "POST");
        withdrawn++;
      } else if (item.patient && !slot.patient_id) {
        const patient = patients.find((other) => other.display_name === item.patient);
        await appointments(`/slots/${slot.slot_id}/booking`, "POST", undefined, patientToken(patient));
        booked++;
      }
    } catch (error) {
      if (error.status !== 409) throw error;
    }
  }
  write(`${created} new patients, ${slotsCreated} new slots, ${booked} bookings, ${withdrawn} withdrawn.\n`);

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
