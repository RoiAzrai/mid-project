// Resets the demo therapist's name in the dev users file and removes every patient login, so that
// seed-demo can create new ones. Synthetic data only. The therapist keeps her username and therapist id.
//   node scripts/prune-demo-users.mjs <users file>            dry run: prints what it would change
//   node scripts/prune-demo-users.mjs <users file> --apply    writes the change
// It never prints a password or a password hash.
import { fileURLToPath } from "node:url";

import { readUsers, removeUsers, upsertUser } from "../src/lib/dev-users.ts";
import { THERAPIST_NAME } from "./demo-data.mjs";

const THERAPIST_ID = "therapist-demo";

/** Returns what was (or, without `apply`, would be) changed. */
export async function pruneDemoUsers({ file, apply = false, write }) {
  const users = await readUsers(file);
  const therapist = users.find((user) => user.role === "therapist" && user.therapist_id === THERAPIST_ID);
  if (!therapist) throw new Error(`no therapist login with id ${THERAPIST_ID} in the users file`);
  const patients = users.filter((user) => user.role === "patient");

  const renamed = therapist.display_name !== THERAPIST_NAME;
  if (renamed) write(`${therapist.username}: display name "${therapist.display_name}" -> "${THERAPIST_NAME}"\n`);
  for (const patient of patients) write(`remove patient login ${patient.username} (${patient.display_name})\n`);
  if (!renamed && patients.length === 0) write("nothing to change\n");

  if (!apply) {
    write("dry run: nothing written (use --apply to write)\n");
    return { renamed, removed: 0 };
  }
  if (renamed) await upsertUser(file, { ...therapist, display_name: THERAPIST_NAME });
  const removed = await removeUsers(file, (user) => user.role === "patient");
  write(`done: ${removed} patient logins removed\n`);
  return { renamed, removed };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [file, ...flags] = process.argv.slice(2);
  const apply = flags.includes("--apply");
  if (!file || flags.some((flag) => flag !== "--apply")) {
    console.error("usage: prune-demo-users.mjs <users file> [--apply]");
    process.exit(2);
  }
  try {
    await pruneDemoUsers({ file, apply, write: (text) => process.stdout.write(text) });
  } catch (error) {
    console.error(`prune-demo-users: ${error.message}`);
    process.exit(1);
  }
}
