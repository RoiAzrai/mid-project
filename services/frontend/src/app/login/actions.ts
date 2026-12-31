"use server";

import { redirect } from "next/navigation";

import { answerCode, answerNewPassword, answerSetupCode, startLogin, type LoginResult } from "../../lib/cognito-login";
import { getConfig } from "../../lib/config";
import { authenticate } from "../../lib/login";
import { clearLoginStep, putBack, saveLoginStep, takeLoginStep, type LoginStep, type TakenStep } from "../../lib/login-step";
import type { MessageKey } from "../../lib/messages.he";
import { followsPasswordRules } from "../../lib/password-rules";
import { HOME } from "../../lib/routes";
import { endSession, startCognitoSession, startSession } from "../../lib/session";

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

  if (getConfig().AUTH_MODE === "cognito") {
    const result = await startLogin(username, password);
    if (result.kind === "retry" || result.kind === "restart") return { error: result.error, username };
    return follow(result);
  }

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

// The steps after the password (AUTH_MODE=cognito). The login page shows the step that the cookie's id leads to.

/** Saves where the sign-in is now and goes there. The session starts only here, after the last step. */
async function follow(result: LoginResult, taken?: TakenStep): Promise<LoginState> {
  switch (result.kind) {
    case "signed-in":
      await clearLoginStep();
      await startCognitoSession(result.session);
      redirect(HOME[result.session.role]);
    case "step":
      await saveLoginStep(result.step);
      redirect("/login");
    case "restart":
      await clearLoginStep();
      redirect(`/login?error=${result.error}`);
    case "retry":
      if (taken) putBack(taken, result.step);
      return { error: result.error };
  }
}

async function stepAt(challenge: LoginStep["challenge"]): Promise<TakenStep> {
  const taken = await takeLoginStep();
  if (taken?.step.challenge === challenge) return taken;
  await clearLoginStep();
  redirect("/login?error=step-expired");
}

/** What was typed cannot be sent to Cognito: the same step again. */
function askAgain(taken: TakenStep, error: MessageKey): LoginState {
  putBack(taken);
  return { error };
}

/** Six digits. Apps show them as "123 456", so spaces are fine. */
function codeIn(form: FormData): string | null {
  const code = String(form.get("code") ?? "").replaceAll(" ", "");
  return /^[0-9]{6}$/.test(code) ? code : null;
}

export async function setNewPassword(_previous: LoginState, form: FormData): Promise<LoginState> {
  const taken = await stepAt("NEW_PASSWORD_REQUIRED");
  const password = String(form.get("password") ?? "");
  if (password !== String(form.get("again") ?? "")) return askAgain(taken, "passwords-differ");
  if (!followsPasswordRules(password)) return askAgain(taken, "weak-password");
  return follow(await answerNewPassword(taken.step, password), taken);
}

export async function connectApp(_previous: LoginState, form: FormData): Promise<LoginState> {
  const taken = await stepAt("MFA_SETUP");
  const code = codeIn(form);
  return code ? follow(await answerSetupCode(taken.step, code), taken) : askAgain(taken, "missing-code");
}

export async function sendCode(_previous: LoginState, form: FormData): Promise<LoginState> {
  const taken = await stepAt("SOFTWARE_TOKEN_MFA");
  const code = codeIn(form);
  return code ? follow(await answerCode(taken.step, code), taken) : askAgain(taken, "missing-code");
}

export async function startOver(): Promise<void> {
  await clearLoginStep();
  redirect("/login");
}
