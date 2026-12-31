// The Cognito sign-in, step by step. It decides what comes next; the cookies are the actions' (app/login/actions.ts).
import { isLocked, recentFailures, recordFailure, type Limiter } from "./attempts";
import { NO_ANSWER, CognitoError, associateSoftwareToken, initiateAuth, respond, verifySoftwareToken, type CognitoAnswer } from "./cognito";
import { KeysUnavailableError, verifyCognitoToken } from "./cognito-token";
import { getConfig } from "./config";
import { normalizeUsername } from "./dev-users";
import type { LoginStep } from "./login-step";
import type { LoginError } from "./messages.he";
import { processWide } from "./process-wide";
import type { Session } from "./tokens";

export type LoginResult =
  | { kind: "signed-in"; session: Session }
  | { kind: "step"; step: LoginStep }
  /** The same screen again. `step` replaces the saved one when Cognito gave a new session string. */
  | { kind: "retry"; error: LoginError; step?: LoginStep }
  /** Back to the username and password. */
  | { kind: "restart"; error: LoginError };

const WRONG_CODE = ["CodeMismatchException", "ExpiredCodeException", "EnableSoftwareTokenMFAException"];
const TOO_MANY = ["TooManyRequestsException", "LimitExceededException"];
// At the password these say something about the user, so they all look like a wrong password.
const ABOUT_THE_USER = [
  "NotAuthorizedException",
  "UserNotFoundException",
  "PasswordResetRequiredException",
  "UserNotConfirmedException",
  "LimitExceededException",
];

const limiter: Limiter = processWide("cognito-attempts", () => new Map());
/** Attempts of each username that Cognito has not answered yet. */
const waiting = processWide("cognito-waiting", () => new Map<string, number>());
const restart = (error: LoginError): LoginResult => ({ kind: "restart", error });

/** What failures are counted under: the name as typed and, once the password was right, Cognito's own name too. A user
 * who can sign in with several names has one count of codes. */
type Names = Pick<LoginStep, "typed"> & Partial<Pick<LoginStep, "username">>;
const keysOf = ({ typed, username = typed }: Names) => [...new Set([typed, username].map(normalizeUsername))];

/** A password or a code, unless the user is locked. Attempts sent at once count before they are answered. */
async function attempt(names: Names, work: () => Promise<LoginResult>): Promise<LoginResult> {
  const { LOGIN_MAX_FAILURES, LOGIN_LOCK_MINUTES } = getConfig();
  const keys = keysOf(names);
  const time = Date.now();
  const inFlight = (key: string) => waiting.get(key) ?? 0;
  const isFull = (key: string) => recentFailures(limiter, key, LOGIN_LOCK_MINUTES * 60_000, time) + inFlight(key) >= LOGIN_MAX_FAILURES;
  if (keys.some((key) => isLocked(limiter, key, time) || isFull(key))) return restart("locked");
  for (const key of keys) waiting.set(key, inFlight(key) + 1);
  try {
    return await work();
  } finally {
    for (const key of keys) {
      if (inFlight(key) > 1) waiting.set(key, inFlight(key) - 1);
      else waiting.delete(key);
    }
  }
}

/** One failure of this user. The password and the codes are counted together. */
async function fail(names: Names, error: LoginError): Promise<LoginResult> {
  const { LOGIN_MAX_FAILURES, LOGIN_LOCK_MINUTES, LOGIN_FAILURE_DELAY_MS } = getConfig();
  const rule = { maxFailures: LOGIN_MAX_FAILURES, lockMs: LOGIN_LOCK_MINUTES * 60_000, time: Date.now() };
  const locked = keysOf(names).map((key) => recordFailure(limiter, key, rule)).includes(true);
  await new Promise((resolve) => setTimeout(resolve, LOGIN_FAILURE_DELAY_MS));
  return locked ? restart("locked") : { kind: "retry", error };
}

function asCognitoError(error: unknown): CognitoError {
  if (!(error instanceof CognitoError)) throw error;
  return error;
}

/** `answered`: the challenge this answer is for, or null for the username and password. */
async function next(answer: CognitoAnswer, answered: LoginStep["challenge"] | null, user: Pick<LoginStep, "username" | "typed">): Promise<LoginResult> {
  if (answer.AuthenticationResult) {
    if (answered !== "MFA_SETUP" && answered !== "SOFTWARE_TOKEN_MFA") {
      console.error("login: tokens without an authenticator code were refused");
      return restart("login-unavailable");
    }
    return signedIn(answer.AuthenticationResult.IdToken, user);
  }

  const { ChallengeName: challenge, Session: session } = answer;
  // For an alias, Cognito wants its own name of the user in the answers.
  const step = { username: answer.ChallengeParameters?.USER_ID_FOR_SRP || user.username, typed: user.typed };
  if (session && (challenge === "NEW_PASSWORD_REQUIRED" || challenge === "SOFTWARE_TOKEN_MFA")) {
    return { kind: "step", step: { ...step, challenge, session } };
  }
  if (session && challenge === "MFA_SETUP") {
    const setup = await associateSoftwareToken(session);
    if (setup.SecretCode && setup.Session) {
      return { kind: "step", step: { ...step, challenge, session: setup.Session, secret: setup.SecretCode } };
    }
  }
  console.error("login: Cognito answered with nothing this sign-in supports");
  return restart("login-unavailable");
}

async function signedIn(token: string, names: Names): Promise<LoginResult> {
  let session: Session | null;
  try {
    session = await verifyCognitoToken(token, getConfig());
  } catch (error) {
    if (!(error instanceof KeysUnavailableError)) throw error;
    console.error(`login: ${error.message}`);
    return restart("login-unavailable");
  }
  if (!session) {
    console.error("login: the ID token is not a valid session (group, ids, name or client)");
    return restart("login-unavailable");
  }
  for (const key of keysOf(names)) limiter.delete(key);
  return { kind: "signed-in", session };
}

/** After the password: a refusal by Cognito, as what the user sees. */
async function refused(error: CognitoError, step: LoginStep): Promise<LoginResult> {
  const { type, lockedOut } = error;
  if (WRONG_CODE.includes(type)) return fail(step, "wrong-code");
  if (type === "InvalidPasswordException") return { kind: "retry", error: "weak-password" };
  if (type === "PasswordHistoryPolicyViolationException") return { kind: "retry", error: "password-used" };
  if (lockedOut || TOO_MANY.includes(type)) return restart("locked");
  if (ABOUT_THE_USER.includes(type)) return restart("step-expired");
  console.error(`login: Cognito refused a step (${type})`);
  return type === NO_ANSWER ? { kind: "retry", error: "login-unavailable" } : restart("login-unavailable");
}

export function startLogin(typed: string, password: string): Promise<LoginResult> {
  return attempt({ typed }, async () => {
    try {
      return await next(await initiateAuth(typed, password), null, { username: typed, typed });
    } catch (caught) {
      const { type } = asCognitoError(caught);
      // Cognito locks only users that exist, so its own lock is one more failure here and not a message.
      if (ABOUT_THE_USER.includes(type)) return fail({ typed }, "invalid-credentials");
      if (TOO_MANY.includes(type)) return restart("locked");
      console.error(`login: Cognito refused the sign-in (${type})`);
      return restart("login-unavailable");
    }
  });
}

export async function answerNewPassword(step: LoginStep, password: string): Promise<LoginResult> {
  try {
    const answer = await respond(step.challenge, step.session, { USERNAME: step.username, NEW_PASSWORD: password });
    return await next(answer, step.challenge, step);
  } catch (error) {
    return refused(asCognitoError(error), step);
  }
}

/** The first code of a new authenticator app. The user is signed in only after Cognito accepted it. */
export function answerSetupCode(step: LoginStep, code: string): Promise<LoginResult> {
  return attempt(step, async () => {
    try {
      const verified = await verifySoftwareToken(step.session, code);
      if (verified.Status !== "SUCCESS" || !verified.Session) {
        const result = await fail(step, "wrong-code");
        return result.kind === "retry" && verified.Session ? { ...result, step: { ...step, session: verified.Session } } : result;
      }
      return await next(await respond(step.challenge, verified.Session, { USERNAME: step.username }), step.challenge, step);
    } catch (error) {
      return refused(asCognitoError(error), step);
    }
  });
}

export function answerCode(step: LoginStep, code: string): Promise<LoginResult> {
  return attempt(step, async () => {
    try {
      const answer = await respond(step.challenge, step.session, { USERNAME: step.username, SOFTWARE_TOKEN_MFA_CODE: code });
      return await next(answer, step.challenge, step);
    } catch (error) {
      return refused(asCognitoError(error), step);
    }
  });
}
