import { describe, expect, it } from "vitest";

import { COGNITO_ENV } from "../test/cognito";
import { loadConfig } from "./config";

const SECRET = "s".repeat(32);

const DEV = {
  APP_ENV: "dev",
  AUTH_MODE: "dev",
  AUTH_ISSUER: "therabrief-dev",
  AUTH_AUDIENCE: "therabrief-dev",
  DEV_JWT_SECRET: SECRET,
  RECORDS_URL: "http://records:8002",
  APPOINTMENTS_URL: "http://appointments:8001",
  COOKIE_SECURE: "false",
  DEV_USERS_FILE: ".dev-users.json",
};

describe("production guard (NFR8)", () => {
  it("refuses to start when APP_ENV is missing", () => {
    expect(() => loadConfig({ ...DEV, APP_ENV: undefined })).toThrow(/APP_ENV: must be dev or production/);
  });

  it("refuses to start when AUTH_MODE is missing", () => {
    expect(() => loadConfig({ ...DEV, AUTH_MODE: undefined })).toThrow(/AUTH_MODE: must be dev or cognito/);
  });

  it("refuses APP_ENV=production with AUTH_MODE=dev", () => {
    expect(() => loadConfig({ ...DEV, APP_ENV: "production" })).toThrow(
      /APP_ENV=production does not allow AUTH_MODE=dev/,
    );
  });

  it("refuses APP_ENV=production with DEV_JWT_SECRET set", () => {
    expect(() => loadConfig({ ...DEV, APP_ENV: "production", AUTH_MODE: "cognito" })).toThrow(
      /DEV_JWT_SECRET must not be set when APP_ENV=production/,
    );
  });

  it("refuses AUTH_MODE=dev with a secret shorter than 32 characters", () => {
    expect(() => loadConfig({ ...DEV, DEV_JWT_SECRET: "s".repeat(31) })).toThrow(
      /DEV_JWT_SECRET must be at least 32 characters/,
    );
  });

  it("refuses AUTH_MODE=dev with no secret", () => {
    expect(() => loadConfig({ ...DEV, DEV_JWT_SECRET: undefined })).toThrow(
      /DEV_JWT_SECRET must be at least 32 characters/,
    );
  });

  it("refuses AUTH_MODE=dev without DEV_USERS_FILE", () => {
    expect(() => loadConfig({ ...DEV, DEV_USERS_FILE: undefined })).toThrow(
      /DEV_USERS_FILE is required when AUTH_MODE=dev/,
    );
  });

  it("refuses APP_ENV=production with DEV_USERS_FILE set", () => {
    expect(() =>
      loadConfig({ ...DEV, APP_ENV: "production", AUTH_MODE: "cognito", DEV_JWT_SECRET: undefined }),
    ).toThrow(/DEV_USERS_FILE must not be set when APP_ENV=production/);
  });

  it("never puts the secret in the refusal message", () => {
    const secret = "do-not-print-me";
    let message = "";
    try {
      loadConfig({ ...DEV, DEV_JWT_SECRET: secret });
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toContain("DEV_JWT_SECRET");
    expect(message).not.toContain(secret);
  });
});

describe("settings", () => {
  it("reads the contract variables and applies the defaults", () => {
    expect(loadConfig(DEV)).toEqual({
      ...DEV,
      COOKIE_SECURE: false,
      DEV_TOKEN_TTL_MINUTES: 60,
      SERVICE_TIMEOUT_SECONDS: 10,
      APP_TIME_ZONE: "Asia/Jerusalem",
      RECORDINGS_REFRESH_SECONDS: 10,
      AI_TIMEOUT_SECONDS: 120,
      ASSISTANT_MAX_MESSAGES: 12,
      REMINDER_MINUTES: 60,
      LOGIN_MAX_FAILURES: 5,
      LOGIN_LOCK_MINUTES: 15,
      LOGIN_FAILURE_DELAY_MS: 400,
      AUTH_JWKS_CACHE_SECONDS: 300,
      LOGIN_STEP_MINUTES: 15,
    });
  });

  it.each(["AUTH_ISSUER", "AUTH_AUDIENCE", "RECORDS_URL", "APPOINTMENTS_URL", "COOKIE_SECURE"])(
    "refuses to start without %s",
    (key) => {
      expect(() => loadConfig({ ...DEV, [key]: undefined })).toThrow(new RegExp(key));
    },
  );

  it.each([
    ["RECORDS_URL", "records:8002"],
    ["COOKIE_SECURE", "yes"],
    ["DEV_TOKEN_TTL_MINUTES", "0"],
    ["SERVICE_TIMEOUT_SECONDS", "soon"],
    ["LOGIN_MAX_FAILURES", "0"],
    ["LOGIN_LOCK_MINUTES", "-1"],
    ["LOGIN_FAILURE_DELAY_MS", "-5"],
    ["AUTH_JWKS_CACHE_SECONDS", "0"],
    ["LOGIN_STEP_MINUTES", "0"],
    ["LOGIN_STEP_MINUTES", "16"],
  ])("refuses an invalid %s", (key, value) => {
    expect(() => loadConfig({ ...DEV, [key]: value })).toThrow(new RegExp(key));
  });
});

describe("recording status refresh", () => {
  it("has a default and refuses a value that is not positive", () => {
    expect(loadConfig(DEV).RECORDINGS_REFRESH_SECONDS).toBe(10);
    expect(() => loadConfig({ ...DEV, RECORDINGS_REFRESH_SECONDS: "0" })).toThrow(/RECORDINGS_REFRESH_SECONDS/);
  });
});

describe("ai-service settings (M5)", () => {
  // Named: no new key is required to start, so a deploy passes before they are set.
  it("starts without AI_URL, with a default timeout", () => {
    expect(loadConfig(DEV).AI_URL).toBeUndefined();
    expect(loadConfig(DEV).AI_TIMEOUT_SECONDS).toBe(120);
  });

  it("reads both", () => {
    const config = loadConfig({ ...DEV, AI_URL: "http://ai:8003", AI_TIMEOUT_SECONDS: "90" });
    expect(config).toMatchObject({ AI_URL: "http://ai:8003", AI_TIMEOUT_SECONDS: 90 });
  });

  it.each([
    ["AI_URL", "ai:8003"],
    ["AI_TIMEOUT_SECONDS", "0"],
  ])("refuses an invalid %s", (key, value) => {
    expect(() => loadConfig({ ...DEV, [key]: value })).toThrow(new RegExp(key));
  });
});

describe("REMINDER_MINUTES", () => {
  it("is 60 unless set", () => {
    expect(loadConfig(DEV).REMINDER_MINUTES).toBe(60);
    expect(loadConfig({ ...DEV, REMINDER_MINUTES: "10080" }).REMINDER_MINUTES).toBe(10080);
  });

  it.each(["0", "-5", "1.5", "", "week"])("refuses %j", (value) => {
    expect(() => loadConfig({ ...DEV, REMINDER_MINUTES: value })).toThrow(/REMINDER_MINUTES/);
  });
});

// The startup guard still refuses this mode (startup.test.ts).
describe("AUTH_MODE=cognito settings", () => {
  // Decision D: at activation only AUTH_MODE changes, so the dev settings may still be there.
  it("reads the settings, also next to the dev login's", () => {
    expect(loadConfig(COGNITO_ENV)).toMatchObject({ AUTH_MODE: "cognito", APP_ENV: "dev" });
    expect(loadConfig({ ...COGNITO_ENV, DEV_JWT_SECRET: undefined, DEV_USERS_FILE: undefined }).AUTH_MODE).toBe("cognito");
  });

  it.each([
    "therabrief-dev",
    "http://cognito-idp.us-east-1.amazonaws.com/us-east-1_Pool",
    "https://cognito-idp.us-east-1.amazonaws.com.evil.example/us-east-1_Pool",
    "https://cognito-idp.us-east-1.amazonaws.com/us-east-1_Pool/",
    "https://cognito-idp.us-east-1.amazonaws.com",
  ])("refuses the issuer %s: passwords are sent to its host", (issuer) => {
    expect(() => loadConfig({ ...COGNITO_ENV, AUTH_ISSUER: issuer })).toThrow(/AUTH_ISSUER must be/);
  });

  it("refuses a session cookie that may travel without https", () => {
    expect(() => loadConfig({ ...COGNITO_ENV, COOKIE_SECURE: "false" })).toThrow(/COOKIE_SECURE must be true/);
  });
});
