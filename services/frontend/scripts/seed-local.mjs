// Synthetic demo data for the LOCAL stack (scripts/local/README.md), through the real service APIs.
// Usage, from services/frontend: npm run seed:local [-- <therapist id>]   (default: therapist-demo)
// It refuses to run unless the settings are dev and both service URLs point at this machine.
import { signToken } from "../src/lib/tokens.ts";
import { zonedToIso } from "../src/lib/time.ts";

const env = process.env;
const therapistId = process.argv[2] ?? "therapist-demo";
const timeZone = env.APP_TIME_ZONE ?? "Asia/Jerusalem";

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
if (!/^[A-Za-z0-9_-]{1,64}$/.test(therapistId)) stop("invalid therapist id");

const settings = {
  issuer: env.AUTH_ISSUER,
  audience: env.AUTH_AUDIENCE,
  secret: env.DEV_JWT_SECRET,
  ttlMinutes: 10,
};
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

const existing = await records("/patients");
if (existing.length > 0) {
  console.log(`seed:local: ${therapistId} already has ${existing.length} patients, nothing to do.`);
  process.exit(0);
}

const created = [];
for (const patient of PATIENTS) created.push(await records("/patients", "POST", patient));
const [first] = created;

const published = await records(`/patients/${first.patient_id}/notes`, "POST", {
  text: "סיכום בדוי: שוחחנו על שגרת שינה ועל טכניקת נשימה לפני השינה.",
  homework: "לתרגל נשימה 4-7-8 בכל ערב ולרשום ביומן שינה.",
});
await records(`/patients/${first.patient_id}/notes/${published.note_id}/publish`, "PUT", { published: true });
await records(`/patients/${first.patient_id}/notes`, "POST", {
  text: "הערה פרטית בדויה של המטפל/ת: לבדוק בפגישה הבאה את יומן השינה.",
  homework: null,
});

// Six slots over the next three days, at 09:00 and 11:00 local time.
const slots = [];
for (let day = 1; day <= 3; day++) {
  const date = new Date(Date.now() + day * 86_400_000).toLocaleDateString("en-CA", { timeZone });
  for (const time of ["09:00", "11:00"]) {
    const start = zonedToIso(date, time, timeZone);
    try {
      slots.push(await appointments("/slots", "POST", { start_time: start, published: true }));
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

console.log(
  `seed:local: ${therapistId}: ${created.length} patients, 2 notes (1 published), ${slots.length} slots (1 booked).`,
);
