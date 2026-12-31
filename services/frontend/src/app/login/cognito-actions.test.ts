// The Cognito sign-in from the form to the session cookie. Only fetch, cookies() and redirect() are stand-ins.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { COGNITO_ENV, TEST_CLIENT, makeCookieJar, makeFakeCognito, makePoolKey, poolClaims } from "../../test/cognito";
import { Redirect } from "../../test/env";

const { jar, api: ownBrowser } = makeCookieJar();
let browser = ownBrowser;
vi.mock("next/headers", () => ({ cookies: async () => browser }));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw new Redirect(url);
  },
}));

const { connectApp, login, logout, sendCode, setNewPassword, startOver } = await import("./actions");
const { readLoginStep } = await import("../../lib/login-step");

const key = makePoolKey("key-1");
const cognito = makeFakeCognito(key.jwk);
const logged: string[] = [];

const PASSWORD = "Old-Secret-1";
const NEW_PASSWORD = "New-Secret-2";
const CODE = "123456";
const SETUP_KEY = "JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP";
const session = (name: string) => `session-${name}-`.padEnd(40, "x");
const challenge = (name: string, from = name) => ({ ChallengeName: name, Session: session(from), ChallengeParameters: { USER_ID_FOR_SRP: realName } });
const tokens = (claims: object = poolClaims("therapist")) => ({
  AuthenticationResult: { IdToken: key.token(claims), AccessToken: "access-token-value", RefreshToken: "refresh-token-value", ExpiresIn: 3600 },
});

let user = 0;
let name: string;
/** Cognito's own name for the user, which may differ from what was typed. */
let realName: string;

beforeEach(() => {
  jar.clear();
  browser = ownBrowser;
  cognito.reset();
  logged.length = 0;
  name = `Demo-${++user}`; // the attempts are counted per username, for the whole process
  realName = `real-user-${user}`;
  for (const [setting, value] of Object.entries(COGNITO_ENV)) vi.stubEnv(setting, value);
  vi.stubGlobal("fetch", cognito.fetch);
  for (const method of ["log", "info", "warn", "error", "debug"] as const) {
    vi.spyOn(console, method).mockImplementation((...parts: unknown[]) => void logged.push(parts.map(String).join(" ")));
  }
});

afterEach(() => {
  // In every test: nothing secret in a log line, and Cognito's own text is never repeated.
  const lines = logged.join("\n");
  for (const secret of [PASSWORD, NEW_PASSWORD, CODE, SETUP_KEY, "session-", "token-value", "eyJ", "private Cognito text", name]) {
    expect(lines).not.toContain(secret);
  }
  expect(cognito.waiting()).toBe(0);
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const form = (fields: Record<string, string>) => {
  const data = new FormData();
  for (const [field, value] of Object.entries(fields)) data.set(field, value);
  return data;
};
/** Where an action leads, or the state it returns to its form. */
const run = (action: Promise<unknown>) =>
  action.catch((reason: unknown) => {
    if (reason instanceof Redirect) return reason.url;
    throw reason;
  });
const signIn = (password = PASSWORD) => run(login({}, form({ username: name, password })));
const sendPassword = (password = NEW_PASSWORD, again = password) => run(setNewPassword({}, form({ password, again })));
const connect = (code = CODE) => run(connectApp({}, form({ code })));
const code = (value = CODE) => run(sendCode({}, form({ code: value })));
const SESSION = "__Host-tb_session";
const STEP = "__Host-tb_login";
const hasSession = () => jar.has(SESSION);
const stepId = () => jar.get(STEP)!.value;
/** What a browser can send: any value under the step cookie's name. */
const sendId = (value: string) => jar.set(STEP, { name: STEP, value });

async function toCodeStep() {
  cognito.answer("InitiateAuth", challenge("SOFTWARE_TOKEN_MFA"));
  expect(await signIn()).toBe("/login");
}
async function toPasswordStep() {
  cognito.answer("InitiateAuth", challenge("NEW_PASSWORD_REQUIRED"));
  expect(await signIn()).toBe("/login");
}
async function toSetupStep() {
  cognito.answer("InitiateAuth", challenge("MFA_SETUP")).answer("AssociateSoftwareToken", { SecretCode: SETUP_KEY, Session: session("associated") });
  expect(await signIn()).toBe("/login");
}

// First in the file, while no keys were ever read.
it("signs nobody in when the token cannot be checked", async () => {
  await toCodeStep();
  cognito.keysDown = true;
  cognito.answer("RespondToAuthChallenge", tokens());
  expect(await code()).toBe("/login?error=login-unavailable");
  expect(jar.size).toBe(0);
});

describe("a returning user: password, then code", () => {
  it("signs in with the calls and fields of the AWS reference", async () => {
    await toCodeStep();
    expect(hasSession()).toBe(false);
    cognito.answer("RespondToAuthChallenge", tokens());
    expect(await code()).toBe("/therapist");

    expect(cognito.calls.map(({ operation, body }) => ({ operation, body }))).toEqual([
      { operation: "InitiateAuth", body: { AuthFlow: "USER_PASSWORD_AUTH", ClientId: TEST_CLIENT, AuthParameters: { USERNAME: name, PASSWORD } } },
      {
        operation: "RespondToAuthChallenge",
        body: {
          ClientId: TEST_CLIENT,
          ChallengeName: "SOFTWARE_TOKEN_MFA",
          Session: session("SOFTWARE_TOKEN_MFA"),
          ChallengeResponses: { USERNAME: realName, SOFTWARE_TOKEN_MFA_CODE: CODE },
        },
      },
    ]);
    expect(cognito.calls[0].url).toBe("https://cognito-idp.us-east-1.amazonaws.com/");
    expect(cognito.calls[0].init.method).toBe("POST");
    expect(new Headers(cognito.calls[0].init.headers).get("content-type")).toBe("application/x-amz-json-1.1");
  });

  it("keeps only the ID token, until it expires, and ends the sign-in", async () => {
    await toCodeStep();
    const answer = tokens(poolClaims("patient"));
    cognito.answer("RespondToAuthChallenge", answer);
    expect(await code()).toBe("/patient");
    const cookie = jar.get(SESSION)!;
    expect(cookie).toMatchObject({ value: answer.AuthenticationResult.IdToken, httpOnly: true, secure: true, sameSite: "lax", path: "/" });
    expect(cookie.maxAge).toBeGreaterThan(3590);
    expect(cookie.maxAge).toBeLessThanOrEqual(3600);
    expect([...jar.keys()]).toEqual([SESSION]);
  });

  it("accepts a code typed with a space, as apps show it", async () => {
    await toCodeStep();
    cognito.answer("RespondToAuthChallenge", tokens());
    expect(await code("123 456")).toBe("/therapist");
    expect(cognito.calls[1].body.ChallengeResponses).toMatchObject({ SOFTWARE_TOKEN_MFA_CODE: CODE });
  });
});

describe("a new user: new password, authenticator app, session", () => {
  it("passes every step, and has no session before the last", async () => {
    await toPasswordStep();
    expect(await readLoginStep()).toMatchObject({ challenge: "NEW_PASSWORD_REQUIRED" });
    expect(hasSession()).toBe(false);

    cognito.answer("RespondToAuthChallenge", challenge("MFA_SETUP")).answer("AssociateSoftwareToken", { SecretCode: SETUP_KEY, Session: session("associated") });
    expect(await sendPassword()).toBe("/login");
    expect(await readLoginStep()).toMatchObject({ challenge: "MFA_SETUP", secret: SETUP_KEY });
    expect(hasSession()).toBe(false);

    cognito.answer("VerifySoftwareToken", { Status: "SUCCESS", Session: session("verified") }).answer("RespondToAuthChallenge", tokens());
    expect(await connect()).toBe("/therapist");
    expect(hasSession()).toBe(true);

    expect(cognito.calls.slice(1).map(({ operation, body }) => ({ operation, body }))).toEqual([
      {
        operation: "RespondToAuthChallenge",
        body: {
          ClientId: TEST_CLIENT,
          ChallengeName: "NEW_PASSWORD_REQUIRED",
          Session: session("NEW_PASSWORD_REQUIRED"),
          ChallengeResponses: { USERNAME: realName, NEW_PASSWORD },
        },
      },
      { operation: "AssociateSoftwareToken", body: { Session: session("MFA_SETUP") } },
      { operation: "VerifySoftwareToken", body: { Session: session("associated"), UserCode: CODE } },
      {
        operation: "RespondToAuthChallenge",
        body: { ClientId: TEST_CLIENT, ChallengeName: "MFA_SETUP", Session: session("verified"), ChallengeResponses: { USERNAME: realName } },
      },
    ]);
  });

  it("asks for a code when the user already has an app", async () => {
    await toPasswordStep();
    cognito.answer("RespondToAuthChallenge", challenge("SOFTWARE_TOKEN_MFA", "after-password"));
    expect(await sendPassword()).toBe("/login");
    expect(await readLoginStep()).toMatchObject({ challenge: "SOFTWARE_TOKEN_MFA", session: session("after-password") });
  });
});

describe("tokens without an authenticator code are refused", () => {
  // Named: Cognito would sign in with the password alone if the pool did not require MFA.
  it("test_tokens_right_after_the_password_give_no_session", async () => {
    cognito.answer("InitiateAuth", tokens());
    expect(await signIn()).toEqual({ error: "login-unavailable", username: name });
    expect(jar.size).toBe(0);
    expect(logged).toEqual(["login: tokens without an authenticator code were refused"]);
  });

  it("test_tokens_right_after_the_new_password_give_no_session", async () => {
    await toPasswordStep();
    cognito.answer("RespondToAuthChallenge", tokens());
    expect(await sendPassword()).toBe("/login?error=login-unavailable");
    expect(jar.size).toBe(0);
  });

  it("test_tokens_for_an_unverified_setup_code_are_never_asked_for", async () => {
    await toSetupStep();
    cognito.answer("VerifySoftwareToken", { Status: "ERROR" });
    expect(await connect()).toEqual({ error: "wrong-code" });
    expect(hasSession()).toBe(false);
  });
});

describe("tokens that are no session", () => {
  it.each([
    ["a therapist with no therapist id", { "custom:therapist_id": undefined }],
    ["a user in no group", { "cognito:groups": [] }],
    ["another client's token", { aud: "another-client" }],
  ])("refuses %s", async (_, changes) => {
    await toCodeStep();
    cognito.answer("RespondToAuthChallenge", tokens(poolClaims("therapist", changes)));
    expect(await code()).toBe("/login?error=login-unavailable");
    expect(jar.size).toBe(0);
  });
});

describe("the password step", () => {
  // Named: the same answer whether the user exists, is disabled, or must be reset.
  it.each(["NotAuthorizedException", "UserNotFoundException", "PasswordResetRequiredException", "UserNotConfirmedException", "LimitExceededException"])(
    "test_%s_looks_like_a_wrong_password",
    async (type) => {
      cognito.refuse("InitiateAuth", type);
      expect(await signIn()).toEqual({ error: "invalid-credentials", username: name });
      expect(jar.size).toBe(0);
    },
  );

  // Named: only a real user is locked by Cognito, so its lock must not show here.
  it("test_cognitos_own_lock_does_not_tell_that_the_user_exists", async () => {
    cognito.refuse("InitiateAuth", "NotAuthorizedException", "Password attempts exceeded");
    expect(await signIn()).toEqual({ error: "invalid-credentials", username: name });
  });

  it.each(["NotAuthorizedException", "UserNotFoundException"])("locks the username after 5 failures, and then does not call Cognito (%s)", async (type) => {
    for (let i = 1; i <= 5; i++) {
      cognito.refuse("InitiateAuth", type);
      expect(await signIn()).toEqual({ error: i < 5 ? "invalid-credentials" : "locked", username: name });
    }
    expect(await signIn()).toEqual({ error: "locked", username: name });
    expect(cognito.calls).toHaveLength(5);
  });

  it("asks to wait when there are too many requests", async () => {
    cognito.refuse("InitiateAuth", "TooManyRequestsException");
    expect(await signIn()).toEqual({ error: "locked", username: name });
  });

  it("asks for both fields and calls nothing", async () => {
    expect(await signIn("")).toEqual({ error: "missing-credentials", username: name });
    expect(cognito.calls).toHaveLength(0);
  });

  it("does not support another challenge", async () => {
    cognito.answer("InitiateAuth", challenge("SMS_MFA"));
    expect(await signIn()).toEqual({ error: "login-unavailable", username: name });
    expect(jar.size).toBe(0);
  });

  it("starts nothing when the app cannot be connected", async () => {
    cognito.answer("InitiateAuth", challenge("MFA_SETUP")).refuse("AssociateSoftwareToken", "SoftwareTokenMFANotFoundException");
    expect(await signIn()).toEqual({ error: "login-unavailable", username: name });
    expect(jar.size).toBe(0);
  });
});

describe("Cognito unavailable", () => {
  const failures: [string, () => Error | { status?: number; body: unknown }][] = [
    ["no connection", () => new TypeError("fetch failed")],
    ["no answer in time", () => new DOMException("timed out", "TimeoutError")],
    ["a server error", () => ({ status: 500, body: { __type: "InternalErrorException", message: "private Cognito text" } })],
    ["an answer that is not JSON", () => ({ body: "<html>" })],
    ["an answer with nothing in it", () => ({ body: {} })],
    ["a wrong setting", () => ({ status: 400, body: { __type: "ResourceNotFoundException", message: "private Cognito text" } })],
  ];

  it.each(failures)("at the password: %s", async (_, reply) => {
    cognito.breakDown("InitiateAuth", reply());
    expect(await signIn()).toEqual({ error: "login-unavailable", username: name });
    expect(jar.size).toBe(0);
    expect(cognito.calls).toHaveLength(1); // no retry
  });

  it("at the code: the step stays, so the user can send it again", async () => {
    await toCodeStep();
    cognito.breakDown("RespondToAuthChallenge");
    expect(await code()).toEqual({ error: "login-unavailable" });
    expect(await readLoginStep()).toMatchObject({ challenge: "SOFTWARE_TOKEN_MFA" });
    expect(hasSession()).toBe(false);
  });
});

describe("the new password step", () => {
  it.each([
    ["two different passwords", NEW_PASSWORD, `${NEW_PASSWORD}x`, "passwords-differ"],
    ["a short password", "Ab-1", "Ab-1", "weak-password"],
    ["no digit", "New-Secret", "New-Secret", "weak-password"],
    ["no capital letter", "new-secret-2", "new-secret-2", "weak-password"],
    ["no small letter", "NEW-SECRET-2", "NEW-SECRET-2", "weak-password"],
    ["no symbol", "NewSecret2", "NewSecret2", "weak-password"],
    ["a space at the end", "New-Secret-2 ", "New-Secret-2 ", "weak-password"],
  ])("refuses %s without calling Cognito", async (_, password, again, error) => {
    await toPasswordStep();
    expect(await sendPassword(password, again)).toEqual({ error });
    expect(cognito.calls).toHaveLength(1);
  });

  it.each([
    ["InvalidPasswordException", "weak-password"],
    ["PasswordHistoryPolicyViolationException", "password-used"],
  ])("explains %s, and the step stays", async (type, error) => {
    await toPasswordStep();
    cognito.refuse("RespondToAuthChallenge", type);
    expect(await sendPassword()).toEqual({ error });
    cognito.answer("RespondToAuthChallenge", challenge("SOFTWARE_TOKEN_MFA"));
    expect(await sendPassword()).toBe("/login");
  });
});

describe("wrong codes", () => {
  it.each(["CodeMismatchException", "ExpiredCodeException"])("at sign-in (%s): the step stays and the next code works", async (type) => {
    await toCodeStep();
    cognito.refuse("RespondToAuthChallenge", type);
    expect(await code()).toEqual({ error: "wrong-code" });
    expect(hasSession()).toBe(false);
    cognito.answer("RespondToAuthChallenge", tokens());
    expect(await code("654321")).toBe("/therapist");
  });

  it.each(["CodeMismatchException", "EnableSoftwareTokenMFAException"])("at the setup (%s): the same key stays", async (type) => {
    await toSetupStep();
    cognito.refuse("VerifySoftwareToken", type);
    expect(await connect()).toEqual({ error: "wrong-code" });
    expect(await readLoginStep()).toMatchObject({ challenge: "MFA_SETUP", secret: SETUP_KEY });
  });

  it("uses the new session when Cognito gives one with the refusal", async () => {
    await toSetupStep();
    cognito.answer("VerifySoftwareToken", { Status: "ERROR", Session: session("next") });
    await connect();
    expect(await readLoginStep()).toMatchObject({ session: session("next"), secret: SETUP_KEY });
  });

  it.each(["", "12345", "1234567", "12345a", "١٢٣٤٥٦"])("asks for 6 digits instead of %j, without calling Cognito", async (value) => {
    await toCodeStep();
    expect(await code(value)).toEqual({ error: "missing-code" });
    expect(cognito.calls).toHaveLength(1);
  });

  // Named: signing in again with the password does not give 5 more codes.
  it("test_five_wrong_codes_lock_the_username_also_across_sign_ins", async () => {
    for (let i = 1; i <= 5; i++) {
      if (i === 1 || i === 3) await toCodeStep();
      cognito.refuse("RespondToAuthChallenge", "CodeMismatchException");
      expect(await code()).toEqual(i < 5 ? { error: "wrong-code" } : "/login?error=locked");
    }
    expect(jar.size).toBe(0);
    expect(await signIn()).toEqual({ error: "locked", username: name });
  });
});

describe("the failures of a username", () => {
  const failFourTimes = async () => {
    for (let i = 1; i <= 4; i++) {
      cognito.refuse("InitiateAuth", "NotAuthorizedException");
      expect(await signIn()).toEqual({ error: "invalid-credentials", username: name });
    }
  };
  const wrongPassword = () => {
    cognito.refuse("InitiateAuth", "NotAuthorizedException");
    return signIn();
  };

  it("are forgotten when that user signs in", async () => {
    await failFourTimes();
    await toCodeStep();
    cognito.answer("RespondToAuthChallenge", tokens(poolClaims("therapist", { "cognito:username": name.toLowerCase() })));
    expect(await code()).toBe("/therapist");
    expect(await wrongPassword()).toEqual({ error: "invalid-credentials", username: name });
  });

  // Named: whatever the browser sends, a wrong code counts for the user whose password was accepted.
  it("test_five_wrong_codes_lock_the_username_whatever_the_browser_sends", async () => {
    for (let i = 1; i <= 5; i++) {
      await toCodeStep();
      const forged = Buffer.from(JSON.stringify({ challenge: "SOFTWARE_TOKEN_MFA", username: "other", typed: `other-${i}`, session: "x" })).toString("base64url");
      jar.set("tb_login_0", { name: "tb_login_0", value: forged });
      jar.set("tb_login", { name: "tb_login", value: forged });
      cognito.refuse("RespondToAuthChallenge", "CodeMismatchException");
      const answer = await run(sendCode({ username: `other-${i}` }, form({ code: CODE, username: `other-${i}`, typed: `other-${i}` })));
      expect(answer).toEqual(i < 5 ? { error: "wrong-code" } : "/login?error=locked");
    }
    expect(await signIn()).toEqual({ error: "locked", username: name });
  });

  // Named: a user with several names (an email, for example) has one count of codes.
  it("test_five_wrong_codes_lock_the_user_under_every_typed_name", async () => {
    const first = name;
    for (let i = 1; i <= 5; i++) {
      name = `${first}-alias-${i}`;
      await toCodeStep();
      cognito.refuse("RespondToAuthChallenge", "CodeMismatchException");
      expect(await code()).toEqual(i < 5 ? { error: "wrong-code" } : "/login?error=locked");
    }
    name = `${first}-alias-6`;
    await toCodeStep();
    const before = cognito.calls.length;
    expect(await code()).toBe("/login?error=locked");
    await toSetupStep();
    expect(await connect()).toBe("/login?error=locked");
    expect(cognito.calls.length - before).toBe(2); // the second sign-in's own two calls, and no code
  });

  // Named: codes sent at the same moment from many sign-ins are counted before Cognito answers.
  it("test_codes_sent_at_once_reach_cognito_at_most_five_times", async () => {
    const ids: string[] = [];
    for (let i = 0; i < 8; i++) {
      jar.clear();
      await toCodeStep();
      ids.push(stepId());
    }
    const before = cognito.calls.length;
    for (let i = 0; i < 5; i++) cognito.refuse("RespondToAuthChallenge", "CodeMismatchException");
    const answers = ids.map((id) => {
      const other = makeCookieJar(); // each code from a browser of its own
      other.jar.set(STEP, { name: STEP, value: id });
      browser = other.api;
      return code();
    });
    await Promise.all(answers);
    browser = ownBrowser;
    expect(cognito.calls.length - before).toBe(5);
    expect(await signIn()).toEqual({ error: "locked", username: name });
  });

  it("test_passwords_sent_at_once_reach_cognito_at_most_five_times", async () => {
    for (let i = 0; i < 5; i++) cognito.refuse("InitiateAuth", "NotAuthorizedException");
    await Promise.all(Array.from({ length: 12 }, () => signIn()));
    expect(cognito.calls).toHaveLength(5);
  });
});

describe("a step that cannot go on starts again", () => {
  it.each([
    ["Cognito's session is over", "NotAuthorizedException", "Invalid session for the user, session is expired.", "step-expired"],
    ["Cognito locked the user", "NotAuthorizedException", "Password attempts exceeded", "locked"],
    ["too many requests", "TooManyRequestsException", undefined, "locked"],
    ["the user is gone", "UserNotFoundException", undefined, "step-expired"],
    ["a wrong setting", "InvalidParameterException", undefined, "login-unavailable"],
  ])("%s", async (_, type, message, error) => {
    await toCodeStep();
    cognito.refuse("RespondToAuthChallenge", type, message);
    expect(await code()).toBe(`/login?error=${error}`);
    expect(jar.size).toBe(0);
  });

  it("when the step's cookie is gone, broken or of another step", async () => {
    expect(await code()).toBe("/login?error=step-expired");
    await toCodeStep();
    expect(await connect()).toBe("/login?error=step-expired");
    await toCodeStep();
    sendId("garbage");
    expect(await code()).toBe("/login?error=step-expired");
    expect(hasSession()).toBe(false);
  });

  it("when the user asks to", async () => {
    await toCodeStep();
    expect(await run(startOver())).toBe("/login");
    expect(jar.size).toBe(0);
  });
});

describe("the cookie of an unfinished sign-in", () => {
  it("is short-lived, for the server only, and a new random id each time", async () => {
    await toPasswordStep();
    expect([...jar.keys()]).toEqual([STEP]);
    expect(jar.get(STEP)).toMatchObject({ httpOnly: true, secure: true, sameSite: "strict", path: "/", maxAge: 900 });
    expect(jar.get(STEP)).not.toHaveProperty("domain");
    const first = stepId();
    expect(first).toMatch(/^[A-Za-z0-9_-]{43}$/); // 256 bits
    await toPasswordStep();
    expect(stepId()).not.toBe(first);
  });

  // Named: everything about the user stays on the server, at every step.
  it("test_no_username_session_string_or_setup_key_is_in_a_cookie", async () => {
    const seen: string[] = [];
    const look = () => {
      for (const { value } of jar.values()) seen.push(value, Buffer.from(value, "base64url").toString("latin1"));
    };
    await toPasswordStep();
    look();
    cognito.answer("RespondToAuthChallenge", challenge("MFA_SETUP")).answer("AssociateSoftwareToken", { SecretCode: SETUP_KEY, Session: session("associated") });
    await sendPassword();
    look();
    cognito.answer("VerifySoftwareToken", { Status: "ERROR", Session: session("next") });
    await connect();
    look();
    await toCodeStep();
    look();
    expect(seen).toHaveLength(8);
    for (const secret of [name, name.toLowerCase(), realName, "session-", SETUP_KEY, PASSWORD, NEW_PASSWORD]) {
      expect(seen.join("\n")).not.toContain(secret);
    }
  });

  // Named: another site under the same parent domain can write these names, but never the ones with the prefix.
  it("test_a_step_cookie_without_the_prefix_is_ignored", async () => {
    await toCodeStep();
    const id = stepId();
    jar.clear();
    for (const planted of ["tb_login", "tb_login_0"]) jar.set(planted, { name: planted, value: id });
    expect(await readLoginStep()).toBeNull();
    expect(await code()).toBe("/login?error=step-expired");
    expect(cognito.calls).toHaveLength(1);
  });

  it("is deleted, with the session cookie, in the way browsers accept", async () => {
    await toCodeStep();
    cognito.answer("RespondToAuthChallenge", tokens());
    await code();
    expect(await run(logout())).toBe("/login");
    expect(jar.size).toBe(0);
  });
});

describe("the id of a step", () => {
  /** The id opens nothing: no screen, no call to Cognito, no session. */
  const isRefused = async (id: string, send: () => Promise<unknown> = code) => {
    const before = cognito.calls.length;
    sendId(id);
    expect(await readLoginStep()).toBe("expired");
    expect(await send()).toBe("/login?error=step-expired");
    expect(cognito.calls).toHaveLength(before);
    expect(hasSession()).toBe(false);
    expect(jar.has(STEP)).toBe(false);
  };

  it("test_an_edited_or_unknown_id_is_refused", async () => {
    await toCodeStep();
    const id = stepId();
    const edited = (id[0] === "A" ? "B" : "A") + id.slice(1);
    for (const value of [edited, id.slice(1), `${id}A`, "A".repeat(43), "__proto__", "x"]) await isRefused(value);
  });

  it("test_an_expired_id_is_refused", async () => {
    await toCodeStep();
    const id = stepId();
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 15 * 60_000 + 1);
    await isRefused(id);
  });

  it("does not live longer after a wrong code", async () => {
    await toCodeStep();
    const id = stepId();
    const start = Date.now();
    const now = vi.spyOn(Date, "now").mockReturnValue(start + 14 * 60_000);
    cognito.refuse("RespondToAuthChallenge", "CodeMismatchException");
    expect(await code()).toEqual({ error: "wrong-code" });
    now.mockReturnValue(start + 15 * 60_000 + 1000);
    await isRefused(id);
  });

  it("test_the_id_of_a_finished_stage_is_refused", async () => {
    await toPasswordStep();
    const first = stepId();
    cognito.answer("RespondToAuthChallenge", challenge("SOFTWARE_TOKEN_MFA"));
    await sendPassword();
    const second = stepId();
    expect(second).not.toBe(first);
    await isRefused(first, () => sendPassword());
    sendId(second);
    cognito.answer("RespondToAuthChallenge", tokens());
    expect(await code()).toBe("/therapist");
    jar.clear();
    await isRefused(second);
  });

  it("test_one_id_sent_twice_at_once_is_used_once", async () => {
    await toCodeStep();
    const id = stepId();
    cognito.answer("RespondToAuthChallenge", tokens());
    const first = code();
    sendId(id);
    expect([await first, await code()].sort()).toEqual(["/login?error=step-expired", "/therapist"]);
    expect(cognito.calls).toHaveLength(2);
  });

  it("is refused after starting over, a lock, or a new sign-in in the same browser", async () => {
    await toCodeStep();
    let id = stepId();
    await run(startOver());
    await isRefused(id);

    await toCodeStep();
    id = stepId();
    await toCodeStep();
    await isRefused(id);

    await toCodeStep();
    id = stepId();
    for (let i = 1; i <= 5; i++) {
      cognito.refuse("RespondToAuthChallenge", "CodeMismatchException");
      await code();
    }
    await isRefused(id);
  });

  // Named: the answer that is on its way must not bring the step back.
  it("test_starting_over_while_a_code_is_checked_ends_the_step", async () => {
    await toCodeStep();
    const id = stepId();
    cognito.refuse("RespondToAuthChallenge", "CodeMismatchException");
    const answer = code();
    await run(startOver());
    expect(await answer).toEqual({ error: "wrong-code" });
    await isRefused(id);
  });

  it("still shows its screen while a code is checked", async () => {
    await toCodeStep();
    cognito.refuse("RespondToAuthChallenge", "CodeMismatchException");
    const answer = code();
    expect(await readLoginStep()).toMatchObject({ challenge: "SOFTWARE_TOKEN_MFA" });
    await answer;
  });

  it("is refused at another stage, and the step is over", async () => {
    await toCodeStep();
    const id = stepId();
    expect(await connect()).toBe("/login?error=step-expired");
    await isRefused(id);
  });
});

describe("in dev mode", () => {
  it("the steps do nothing and Cognito is not called", async () => {
    await toCodeStep();
    vi.stubEnv("AUTH_MODE", "dev");
    vi.stubEnv("AUTH_ISSUER", "therabrief-dev");
    expect(await readLoginStep()).toBeNull();
    expect(await code()).toBe("/login?error=step-expired");
    expect(cognito.calls).toHaveLength(1);
  });
});
