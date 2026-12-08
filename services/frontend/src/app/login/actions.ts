"use server";

import { redirect } from "next/navigation";

import { authenticate } from "../../lib/login";
import type { MessageKey } from "../../lib/messages.he";
import { HOME } from "../../lib/routes";
import { endSession, startSession } from "../../lib/session";

export type LoginState = { error?: MessageKey; username?: string };

const ERROR_BY_REASON = {
  invalid: "invalid-credentials",
  locked: "locked",
  unavailable: "login-unavailable",
} as const;

/** One form for every user: the role comes from the user record. */
export async function login(_previous: LoginState, form: FormData): Promise<LoginState> {
  const username = String(form.get("username") ?? "").trim();
  const password = String(form.get("password") ?? "");
  if (!username || !password) return { error: "missing-credentials", username };

  const result = await authenticate(username, password);
  // The typed username goes back to the form; the password never does.
  if (!result.ok) return { error: ERROR_BY_REASON[result.reason], username };

  await startSession(result.identity);
  redirect(HOME[result.identity.role]);
}

export async function logout(): Promise<void> {
  await endSession();
  redirect("/login");
}
