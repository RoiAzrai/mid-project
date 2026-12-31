// An unfinished Cognito sign-in. It stays in this server's memory; the browser gets a cookie with its random id and
// nothing about the user. It is not a session. A server restart clears it, and the user signs in again.
import { randomBytes } from "node:crypto";
import { cookies } from "next/headers";

import { getConfig } from "./config";
import { normalizeUsername } from "./dev-users";
import { processWide } from "./process-wide";

export type LoginStep = {
  challenge: "NEW_PASSWORD_REQUIRED" | "MFA_SETUP" | "SOFTWARE_TOKEN_MFA";
  /** The name Cognito uses for the user. */
  username: string;
  /** The name as typed: for the authenticator app's label and for counting failures. */
  typed: string;
  /** Cognito's session string. */
  session: string;
  /** MFA_SETUP only: the key for the authenticator app. */
  secret?: string;
};
/** `busy`: an answer to it is being checked. */
type Saved = { step: LoginStep; expiresAt: number; busy: boolean };
/** A step held for one answer. */
export type TakenStep = { id: string; step: LoginStep };

// Only a browser on this very host, over https, can be given a cookie with this prefix.
const COOKIE = "__Host-tb_login";
const WHERE = { name: COOKIE, httpOnly: true, secure: true, sameSite: "strict", path: "/" } as const;

export const MAX_STEPS = 1000;
export const MAX_STEPS_PER_USER = 5;
/** By id, the oldest first. */
const steps = processWide("login-steps", () => new Map<string, Saved>());

/** The step with this id, unless it expired. */
function find(id: string): Saved | undefined {
  const saved = steps.get(id);
  return saved && saved.expiresAt > Date.now() ? saved : undefined;
}

/** Room for one more of this user: only a few each, so nobody can push out the sign-ins of others. */
function makeRoom({ username }: LoginStep): void {
  const own = [...steps].filter(([, { step }]) => normalizeUsername(step.username) === normalizeUsername(username));
  if (own.length >= MAX_STEPS_PER_USER) steps.delete(own[0][0]);
  if (steps.size < MAX_STEPS) return;
  for (const id of steps.keys()) if (!find(id)) steps.delete(id);
  if (steps.size >= MAX_STEPS) steps.delete([...steps.keys()][0]);
}

/** A new stage, with a new id. The browser's earlier step, if it had one, is over. */
export async function saveLoginStep(step: LoginStep): Promise<void> {
  const jar = await cookies();
  steps.delete(jar.get(COOKIE)?.value ?? "");
  makeRoom(step);
  const id = randomBytes(32).toString("base64url");
  const minutes = getConfig().LOGIN_STEP_MINUTES;
  steps.set(id, { step, expiresAt: Date.now() + minutes * 60_000, busy: false });
  jar.set({ ...WHERE, value: id, maxAge: minutes * 60 });
}

export async function clearLoginStep(): Promise<void> {
  const jar = await cookies();
  steps.delete(jar.get(COOKIE)?.value ?? "");
  jar.delete(WHERE); // with the same attributes: browsers ignore a deletion of a __Host- cookie without them
}

/** The step the browser is at. "expired": it has an id that this server does not know (any more). */
export async function readLoginStep(): Promise<LoginStep | "expired" | null> {
  if (getConfig().AUTH_MODE !== "cognito") return null;
  const id = (await cookies()).get(COOKIE)?.value;
  return id === undefined ? null : (find(id)?.step ?? "expired");
}

/** Holds the step for one answer: until putBack(), its id is refused to any other. */
export async function takeLoginStep(): Promise<TakenStep | null> {
  if (getConfig().AUTH_MODE !== "cognito") return null;
  const id = (await cookies()).get(COOKIE)?.value ?? "";
  const saved = find(id);
  if (!saved || saved.busy) return null;
  saved.busy = true;
  return { id, step: saved.step };
}

/** Another try at the same stage: the same id and end time, unless the step was deleted meanwhile. `changed` is the
 * step with a new session string from Cognito. */
export function putBack({ id, step }: TakenStep, changed: LoginStep = step): void {
  const saved = steps.get(id);
  if (saved) steps.set(id, { ...saved, step: changed, busy: false });
}
