// Test settings only: a fake secret and fake service URLs. Tests never call a real service.
export const TEST_SECRET = "t".repeat(32);

export const TEST_ENV = {
  APP_ENV: "dev",
  AUTH_MODE: "dev",
  AUTH_ISSUER: "therabrief-dev",
  AUTH_AUDIENCE: "therabrief-dev",
  DEV_JWT_SECRET: TEST_SECRET,
  RECORDS_URL: "http://records.test:8002",
  APPOINTMENTS_URL: "http://appointments.test:8001",
  AI_URL: "http://ai.test:8003",
  COOKIE_SECURE: "false",
  // Tests that read users point this at their own temporary file.
  DEV_USERS_FILE: "/nonexistent/therabrief-test-users.json",
  LOGIN_FAILURE_DELAY_MS: "0",
} as const;

export const TEST_TOKEN_SETTINGS = {
  issuer: TEST_ENV.AUTH_ISSUER,
  audience: TEST_ENV.AUTH_AUDIENCE,
  secret: TEST_SECRET,
  ttlMinutes: 60,
};

// Thrown by the mocked next/navigation redirect(), like Next's own NEXT_REDIRECT error.
export class Redirect extends Error {
  constructor(readonly url: string) {
    super(`redirect ${url}`);
  }
}

export function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}
