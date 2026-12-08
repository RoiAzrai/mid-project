// Which demo logins seed-local.mjs writes. A password that is already in the credentials file is
// reused, so it never changes between runs; only a missing or invalid entry gets a new one.
const THERAPIST_WHO = "מטפל/ת";
const MIN_PASSWORD_LENGTH = 12;
const HEADER = "# Demo logins for the LOCAL stack. Synthetic users. Never commit this file.";

/** The valid "username<tab>password<tab>who" lines, by username. */
function parse(text) {
  const entries = new Map();
  for (const line of text.split(/\r?\n/)) {
    const [username, password, who] = line.split("\t");
    if (line.startsWith("#") || !/^[a-z0-9_-]{1,64}$/.test(username) || !who) continue;
    if ((password ?? "").length >= MIN_PASSWORD_LENGTH) entries.set(username, { username, password, who });
  }
  return entries;
}

/**
 * The therapist's login and one for each patient. A patient keeps their username: the one they have
 * now, else the file's entry with their name (their record id changes when the local store restarts).
 */
export function planLogins({ credentials, users, therapistId, therapistName, patients, newPassword, newUsername }) {
  const known = parse(credentials);
  const ids = new Set(patients.map((patient) => patient.patient_id));
  const taken = new Set();
  const logins = [];
  let generated = 0;

  function add(username, who, user) {
    let password = known.get(username)?.password;
    if (!password) {
      password = newPassword();
      generated++;
    }
    known.set(username, { username, password, who });
    taken.add(username);
    logins.push({ password, user: { username, therapist_id: therapistId, ...user } });
  }

  add(therapistId.toLowerCase(), THERAPIST_WHO, { role: "therapist", display_name: therapistName });

  for (const patient of patients) {
    const { patient_id, display_name } = patient;
    // Another therapist's login, or another current patient's, is not free to use.
    const isFree = (name) =>
      !taken.has(name) &&
      !users.some(
        (user) =>
          user.username === name &&
          (user.therapist_id !== therapistId || (user.patient_id !== patient_id && ids.has(user.patient_id))),
      );
    let username =
      users.find((user) => user.therapist_id === therapistId && user.patient_id === patient_id)?.username ??
      [...known.values()].filter((entry) => entry.who === display_name && isFree(entry.username)).at(-1)?.username;
    if (!username) {
      do username = newUsername();
      while (known.has(username) || users.some((user) => user.username === username));
    }
    add(username, display_name, { role: "patient", patient_id, display_name });
  }

  const lines = [...known.values()].map((entry) => `${entry.username}\t${entry.password}\t${entry.who}`);
  return { logins, generated, credentials: `${HEADER}\n${lines.join("\n")}\n` };
}

/** All the console says about logins: counts and the file's path, never a username or password. */
export function loginSummary({ logins, generated }, path) {
  return `seed:local: ${logins.length} logins ready (${generated} new passwords). Usernames and passwords are in ${path}`;
}
