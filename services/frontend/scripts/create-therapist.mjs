// The first therapist login on the instance (deploy/README.md). Run it once, in an interactive SSM
// session, inside the frontend container:
//   npm run --silent create-therapist                  therapist-demo
//   npm run --silent create-therapist -- <therapist id>
// It writes one user to DEV_USERS_FILE (scrypt hash only) and shows the new password in that terminal
// and nowhere else: not in a file or a log. Without a terminal it refuses, because that output is stored.
import { fileURLToPath } from "node:url";

import { addUser, readUsers } from "../src/lib/dev-users.ts";
import { hashPassword, newPassword } from "../src/lib/passwords.ts";

// An invented name (synthetic data only), the same as seed-local.mjs uses.
const THERAPIST_NAME = "ד״ר דנה דמו";

export async function createTherapist({ env, args, interactive, write }) {
  if (!interactive) throw new Error("run it in an interactive terminal: it shows a password");
  if (env.APP_ENV !== "dev" || env.AUTH_MODE !== "dev") throw new Error("APP_ENV and AUTH_MODE must both be dev");
  const file = env.DEV_USERS_FILE;
  if (!file) throw new Error("DEV_USERS_FILE is not set");
  const therapistId = args[0] ?? "therapist-demo";
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(therapistId)) throw new Error("invalid therapist id");

  const users = await readUsers(file);
  if (users.some((user) => user.role === "therapist" && user.therapist_id === therapistId)) {
    throw new Error("this therapist already has a login: nothing changed");
  }
  const username = therapistId.toLowerCase();
  const password = newPassword();
  await addUser(file, {
    username,
    role: "therapist",
    therapist_id: therapistId,
    display_name: THERAPIST_NAME,
    password: await hashPassword(password),
    created_at: new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
  });
  write(`username: ${username}\npassword: ${password}\nWrite it down now: it is not stored and will not be shown again.\n`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    await createTherapist({
      env: process.env,
      args: process.argv.slice(2),
      interactive: Boolean(process.stdout.isTTY),
      write: (text) => process.stdout.write(text),
    });
  } catch (error) {
    console.error(`create-therapist: ${error.message}`);
    process.exit(1);
  }
}
