// Synthetic demo data and demo logins for the LOCAL stack (scripts/local/README.md).
// Usage, from services/frontend:
//   npm run seed:local                      therapist-demo, its patients, and a login for each
//   npm run seed:local -- <therapist id>    another therapist
//   npm run seed:local -- --reset           new passwords for the therapist and all its patients, and
//                                           booking-screen slots: the next 14 days, Sunday to Thursday, 08:00 to 16:00,
//                                           and demo summaries for every patient who has no notes,
//                                           and a few bookings (one then withdrawn) in what is left of this week
// Data goes through the real service APIs. Logins go to DEV_USERS_FILE (scrypt hashes only, plus the
// fictional display name shown on screen). A users file from before display names needs --reset once.
// The passwords are printed here and kept in .demo-credentials.txt (mode 600, gitignored), never in git.
// It refuses to run unless the settings are dev and both service URLs point at this machine.
import { readFile, writeFile, chmod } from "node:fs/promises";

import { isOrphan, readUsers, removeUsers, RESET_HINT, upsertUser } from "../src/lib/dev-users.ts";
import { hashPassword, newPassword, newUsername } from "../src/lib/passwords.ts";
import { zonedToIso } from "../src/lib/time.ts";
import { signToken } from "../src/lib/tokens.ts";
import { seedDemoNotes } from "./seed-notes.mjs";

// An invented name for the therapist's login (the patients' logins use their own record's name).
const THERAPIST_NAME = "ד״ר דנה דמו";
const CREDENTIALS_FILE = ".demo-credentials.txt";
const env = process.env;
const args = process.argv.slice(2);
const reset = args.includes("--reset");
const therapistId = args.find((arg) => !arg.startsWith("--")) ?? "therapist-demo";
const timeZone = env.APP_TIME_ZONE ?? "Asia/Jerusalem";
const usersFile = env.DEV_USERS_FILE;

function stop(message) {
  console.error(`seed:local: ${message}`);
  process.exit(1);
}

const isLocal = (url) => {
  try {
    return ["localhost", "127.0.0.1"].includes(new URL(url).hostname);
  } catch {
    return false;
  }
};
if (env.APP_ENV !== "dev" || env.AUTH_MODE !== "dev") stop("APP_ENV and AUTH_MODE must both be dev");
if (!isLocal(env.RECORDS_URL) || !isLocal(env.APPOINTMENTS_URL)) stop("RECORDS_URL and APPOINTMENTS_URL must be localhost");
if ((env.DEV_JWT_SECRET ?? "").length < 32) stop("DEV_JWT_SECRET is missing or shorter than 32 characters");
if (!usersFile) stop("DEV_USERS_FILE is not set (see .env.example)");
if (!/^[A-Za-z0-9_-]{1,64}$/.test(therapistId)) stop("invalid therapist id");

const settings = { issuer: env.AUTH_ISSUER, audience: env.AUTH_AUDIENCE, secret: env.DEV_JWT_SECRET, ttlMinutes: 10 };
const therapistToken = signToken({ role: "therapist", therapistId }, settings);

async function call(base, path, token, method = "GET", body) {
  const response = await fetch(`${base}${path}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  // Only the status: a response body may hold patient text.
  if (!response.ok) throw Object.assign(new Error(`${method} ${path.split("/")[1]}: HTTP ${response.status}`), { status: response.status });
  return response.json();
}
const records = (path, method, body) => call(env.RECORDS_URL, path, therapistToken, method, body);
const appointments = (path, method, body) => call(env.APPOINTMENTS_URL, path, therapistToken, method, body);

// --- demo data: only when the therapist has no patients yet --------------------------------

// Synthetic patients only: invented names and stories.
const PATIENTS = [
  {
    display_name: "נועה דמו",
    treatment_approaches: ["CBT", "PE"],
    focus_topics: ["שינה", "סיוטים", "חזרה לעבודה"],
    index_event: "אירוע בדוי לצורכי הדגמה: חשיפה לאירוע ביטחוני במהלך שירות מילואים.",
  },
  {
    display_name: "איתי דמו",
    treatment_approaches: ["EMDR"],
    focus_topics: ["חרדה", "ריכוז"],
    index_event: "אירוע בדוי לצורכי הדגמה: תאונת דרכים.",
  },
  {
    display_name: "שירה דמו",
    treatment_approaches: ["ACT"],
    focus_topics: ["אבל", "קשרים משפחתיים"],
    index_event: null,
  },
];

async function createDemoData() {
  const created = [];
  for (const patient of PATIENTS) created.push(await records("/patients", "POST", patient));
  const [first] = created;

  // With --reset every patient gets the demo summaries further down instead.
  if (!reset) {
    const published = await records(`/patients/${first.patient_id}/notes`, "POST", {
      text: "סיכום בדוי: שוחחנו על שגרת שינה ועל טכניקת נשימה לפני השינה.",
      homework: "לתרגל נשימה 4-7-8 בכל ערב ולרשום ביומן שינה.",
    });
    await records(`/patients/${first.patient_id}/notes/${published.note_id}/publish`, "PUT", { published: true });
    await records(`/patients/${first.patient_id}/notes`, "POST", {
      text: "הערה פרטית בדויה של המטפל/ת: לבדוק בפגישה הבאה את יומן השינה.",
      homework: null,
    });
  }

  // Six slots over the next three days, at 09:00 and 11:00 local time.
  const slots = [];
  for (let day = 1; day <= 3; day++) {
    const date = new Date(Date.now() + day * 86_400_000).toLocaleDateString("en-CA", { timeZone });
    for (const time of ["09:00", "11:00"]) {
      try {
        slots.push(await appointments("/slots", "POST", { start_time: zonedToIso(date, time, timeZone), published: true }));
      } catch (error) {
        if (error.status !== 409) throw error; // 409: a slot already exists at that time
      }
    }
  }

  // The first patient books the first slot, so the schedule shows a booked slot.
  if (slots.length > 0) {
    const patientToken = signToken({ role: "patient", therapistId, patientId: first.patient_id }, settings);
    await call(env.APPOINTMENTS_URL, `/slots/${encodeURIComponent(slots[0].slot_id)}/booking`, patientToken, "POST");
  }
  console.log(`seed:local: ${created.length} patients,${reset ? "" : " 2 notes (1 published),"} ${slots.length} slots (1 booked).`);
}

let patients = await records("/patients");
if (patients.length === 0) {
  await createDemoData();
  patients = await records("/patients");
}

// --- booking-screen slots (--reset only) -----------------------------------------------------
// Published hourly slots for the next 14 days, Sunday to Thursday, 08:00 to 16:00, through the appointments
// API with the therapist token this script already signs. Every 10th one is left unpublished, so the grid
// shows an unavailable cell. Safe to repeat: a 409 means the slot already exists. Times already past are skipped.
// The same grid as src/lib/week.ts (not imported: Node cannot resolve that file's extensionless imports).
const FIRST_HOUR = 8;
const LAST_HOUR = 16;
const addDays = (date, days) => new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const isSundayToThursday = (date) => new Date(`${date}T12:00:00Z`).getUTCDay() <= 4;

async function createBookingSlots() {
  const today = new Date().toLocaleDateString("en-CA", { timeZone });
  let created = 0;
  let unpublished = 0;
  let index = 0;
  for (let offset = 0; offset < 14; offset++) {
    const date = addDays(today, offset);
    if (!isSundayToThursday(date)) continue;
    for (let hour = FIRST_HOUR; hour <= LAST_HOUR; hour++) {
      const start = zonedToIso(date, `${String(hour).padStart(2, "0")}:00`, timeZone);
      if (!start || Date.parse(start) <= Date.now()) continue;
      const published = ++index % 10 !== 0;
      try {
        await appointments("/slots", "POST", { start_time: start, published });
        created++;
        if (!published) unpublished++;
      } catch (error) {
        if (error.status !== 409) throw error; // 409: a slot already exists at that time
      }
    }
  }
  console.log(`seed:local: ${created} new slots for the booking screen (${unpublished} unpublished), from ${String(FIRST_HOUR).padStart(2, "0")}:00.`);
}
if (reset) await createBookingSlots();

// --- this week's bookings, for the therapist's weekly summary (--reset only) ------------------
// Only a slot that has not started can be booked or withdrawn, so this uses what is left of Sunday to
// Thursday. One booking is then withdrawn: it keeps its patient_id and must not show in the summary.
// Safe to repeat: bookings already in this week count toward the total.
const WEEK_BOOKINGS = 4;

async function createWeekBookings() {
  const today = new Date().toLocaleDateString("en-CA", { timeZone });
  const sunday = addDays(today, -new Date(`${today}T12:00:00Z`).getUTCDay());
  const range = new URLSearchParams({
    from: zonedToIso(sunday, "00:00", timeZone),
    to: zonedToIso(addDays(sunday, 5), "00:00", timeZone), // Friday 00:00
  });
  const slots = await appointments(`/slots?${range}`);
  const free = slots.filter((slot) => slot.status === "free" && slot.published && Date.parse(slot.start_time) > Date.now());
  const booked = slots.filter((slot) => slot.status === "booked").length;
  const toKeep = Math.max(0, WEEK_BOOKINGS - booked);
  const toWithdraw = slots.some((slot) => slot.status === "cancelled" && slot.patient_id) ? 0 : 1;
  const count = Math.min(toKeep + toWithdraw, free.length);

  let withdrawn = 0;
  for (let i = 0; i < count; i++) {
    const slot = free[Math.floor((i * free.length) / count)]; // spread over the days that are left
    const patient = patients[(booked + i) % patients.length];
    const patientToken = signToken({ role: "patient", therapistId, patientId: patient.patient_id }, settings);
    const path = `/slots/${encodeURIComponent(slot.slot_id)}`;
    await call(env.APPOINTMENTS_URL, `${path}/booking`, patientToken, "POST");
    if (i >= toKeep) {
      await appointments(`${path}/cancel`, "POST");
      withdrawn++;
    }
  }
  console.log(`seed:local: this week: ${count - withdrawn} new bookings, ${withdrawn} booked and then withdrawn.`);
  if (count < toKeep + toWithdraw) console.log("seed:local: not enough future slots are left in this week (Sunday to Thursday).");
}
if (reset) await createWeekBookings();

// --- demo summaries for the patient's screen (--reset only) -----------------------------------

if (reset) {
  const { seeded, skipped } = await seedDemoNotes(patients, records);
  console.log(`seed:local: demo summaries (2 published, 1 private) for ${seeded} patient(s); ${skipped} already had notes.`);
}

// --- logins: the therapist, and every patient without one ----------------------------------

const issued = []; // { username, password, who } issued in this run
const now = new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
// --reset also clears what it could never rewrite: users with no name, and logins of patients that no longer exist.
if (reset) {
  const patientIds = new Set(patients.map((patient) => patient.patient_id));
  const removed = await removeUsers(usersFile, (user) => isOrphan(user, therapistId, patientIds));
  if (removed > 0) console.log(`seed:local: removed ${removed} orphan login(s) (no name, or a patient that no longer exists).`);
}
// An older file has users with no display_name: only --reset may repair it, and the check stops anything else.
const users = await readUsers(usersFile, { allowMissingNames: true });
if (!reset && users.some((user) => !user.display_name)) {
  stop(`the users file has a user with no display_name: ${RESET_HINT}`);
}
const byUsername = new Map(users.map((user) => [user.username, user]));

async function issue(user, who) {
  const password = newPassword();
  const hash = await hashPassword(password);
  await upsertUser(usersFile, { ...user, password: hash, created_at: byUsername.get(user.username)?.created_at ?? now });
  byUsername.set(user.username, user);
  issued.push({ username: user.username, password, who });
}

const therapistUser = byUsername.get(therapistId.toLowerCase());
if (!therapistUser || reset) {
  await issue(
    { username: therapistId.toLowerCase(), role: "therapist", therapist_id: therapistId, display_name: THERAPIST_NAME },
    "מטפל/ת",
  );
}

for (const patient of patients) {
  const login = users.find((user) => user.patient_id === patient.patient_id);
  if (login && !reset) continue;
  let username = login?.username ?? newUsername();
  while (!login && byUsername.has(username)) username = newUsername();
  await issue(
    { username, role: "patient", therapist_id: therapistId, patient_id: patient.patient_id, display_name: patient.display_name },
    patient.display_name,
  );
}

// --- credentials: merged into the gitignored file, then printed ----------------------------

const known = new Map();
try {
  for (const line of (await readFile(CREDENTIALS_FILE, "utf8")).split("\n")) {
    const [username, password, who] = line.split("\t");
    if (username && password && !username.startsWith("#")) known.set(username, { username, password, who });
  }
} catch {
  // no file yet
}
for (const entry of issued) known.set(entry.username, entry);
const lines = [...known.values()].map((entry) => `${entry.username}\t${entry.password}\t${entry.who}`);
await writeFile(
  CREDENTIALS_FILE,
  `# Demo logins for the LOCAL stack. Synthetic users. Never commit this file.\n${lines.join("\n")}\n`,
  { mode: 0o600 },
);
await chmod(CREDENTIALS_FILE, 0o600);

if (issued.length === 0) {
  console.log(`seed:local: every user already has a login. Passwords from earlier runs are in ${CREDENTIALS_FILE}.`);
  console.log("seed:local: run with -- --reset for new passwords.");
} else {
  console.log(`seed:local: new logins (also saved in services/frontend/${CREDENTIALS_FILE}):`);
  console.log("");
  for (const entry of issued) console.log(`  ${entry.username.padEnd(16)} ${entry.password}   ${entry.who}`);
  console.log("");
}
