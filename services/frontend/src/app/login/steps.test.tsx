// The three sign-in screens, as the server renders them.
import { renderToStaticMarkup } from "react-dom/server";
import { encode } from "uqr";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { COGNITO_ENV, makeCookieJar } from "../../test/cognito";
import { TEST_ENV } from "../../test/env";

const { jar, api } = makeCookieJar();
vi.mock("next/headers", () => ({ cookies: async () => api }));
vi.mock("next/navigation", () => ({ redirect: () => {} }));

const { default: LoginPage } = await import("./page");
const { saveLoginStep } = await import("../../lib/login-step");
const { messageFor } = await import("../../lib/messages.he");

const SECRET = "JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP";
const step = { username: "real-user", typed: "p-k7 m&q", session: "s".repeat(40) };
const page = async (query: Record<string, string> = {}) => renderToStaticMarkup(await LoginPage({ searchParams: Promise.resolve(query) }));
const input = (html: string, id: string) => html.match(new RegExp(`<input[^>]*id="${id}"[^>]*>`))?.[0] ?? "";

beforeEach(() => {
  jar.clear();
  for (const [key, value] of Object.entries(COGNITO_ENV)) vi.stubEnv(key, value);
});
afterEach(() => vi.unstubAllEnvs());

it("starts with the same form as the dev login", async () => {
  const cognito = await page();
  expect(cognito).toContain("שם משתמש");
  for (const [key, value] of Object.entries(TEST_ENV)) vi.stubEnv(key, value);
  expect(await page()).toBe(cognito);
});

it("בחירת סיסמה חדשה: the password twice, with the rules", async () => {
  await saveLoginStep({ ...step, challenge: "NEW_PASSWORD_REQUIRED" });
  const html = await page();
  expect(html).toMatch(/<h1[^>]*>בחירת סיסמה חדשה<\/h1>/);
  for (const id of ["password", "again"]) {
    expect(input(html, id)).toContain('type="password"');
    expect(input(html, id)).toContain('autoComplete="new-password"');
  }
  for (const rule of ["8 תווים לפחות", "אות גדולה באנגלית", "אות קטנה באנגלית", "ספרה", "סימן"]) expect(html).toContain(rule);
  expect(html).not.toContain(step.session);
});

describe("חיבור אפליקציית אימות", () => {
  const uri = `otpauth://totp/TheraBrief:p-k7%20m%26q?secret=${SECRET}&issuer=TheraBrief`;

  it("shows the QR code, the link and the key", async () => {
    await saveLoginStep({ ...step, challenge: "MFA_SETUP", secret: SECRET });
    const html = await page();
    expect(html).toMatch(/<h1[^>]*>חיבור אפליקציית אימות<\/h1>/);
    expect(html).toContain(`href="${uri.replaceAll("&", "&amp;")}"`);
    expect(html).toContain("פתיחה באפליקציה");
    expect(html).toContain(`>${SECRET}<`);
    expect(html).toContain("העתקת המפתח");
    expect(html).not.toContain(step.session);
  });

  // Named: the setup key leaves this server only in the page itself.
  it("test_the_qr_code_is_drawn_here_and_asks_no_other_service", async () => {
    await saveLoginStep({ ...step, challenge: "MFA_SETUP", secret: SECRET });
    const html = await page();
    expect(html).not.toMatch(/<img|https?:\/\/(?!www\.w3\.org)/);
    const dark = encode(uri, { border: 4 }).data.flat().filter(Boolean).length;
    const drawn = html.match(/role="img"[^>]*aria-label="קוד QR[^"]*"[^>]*>.*?<path d="([^"]+)"/)?.[1] ?? "";
    expect(drawn.match(/M/g)).toHaveLength(dark);
  });
});

it("קוד אימות: a 6 digit code, with the phone's numeric keyboard", async () => {
  await saveLoginStep({ ...step, challenge: "SOFTWARE_TOKEN_MFA" });
  const html = await page();
  expect(html).toMatch(/<h1[^>]*>קוד אימות<\/h1>/);
  expect(input(html, "code")).toContain('inputMode="numeric"');
  expect(input(html, "code")).toContain('autoComplete="one-time-code"');
  expect(html).toContain("התחלה מחדש");
});

describe("a message after a sign-in that started again", () => {
  it.each(["step-expired", "locked", "login-unavailable"])("shows %s", async (error) => {
    expect(await page({ error })).toContain(messageFor(error));
  });

  // After a server restart the browser still has the id, and the server no longer has the step.
  it("test_after_a_server_restart_the_user_is_told_to_sign_in_again", async () => {
    jar.set("__Host-tb_login", { name: "__Host-tb_login", value: "A".repeat(43) });
    const html = await page();
    expect(html).toContain("הכניסה הקודמת לא הושלמה וכבר אינה פעילה. יש להיכנס שוב.");
    expect(html).toContain("שם משתמש");
    expect(await page({ error: "locked" })).toContain(messageFor("locked"));
  });

  it("shows nothing for another value of the address", async () => {
    expect(await page({ error: "<b>x</b>" })).toBe(await page());
  });

  // The dev login is unchanged: it ignores the address, as before.
  it("shows nothing in dev mode", async () => {
    for (const [key, value] of Object.entries(TEST_ENV)) vi.stubEnv(key, value);
    expect(await page({ error: "locked" })).toBe(await page());
  });
});
