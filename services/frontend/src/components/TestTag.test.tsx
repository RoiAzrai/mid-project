import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { TEST_ENV } from "../test/env";

let appEnv = "dev";
vi.mock("../lib/config", () => ({ getConfig: () => ({ APP_ENV: appEnv }) }));
vi.mock("next/navigation", () => ({ usePathname: () => "/therapist", useRouter: () => ({ back: () => {}, push: () => {} }) }));
vi.mock("../app/login/actions", () => ({ logout: async () => {}, login: async () => ({}) }));

const { TestTag, TEST_TAG_NOTE } = await import("./TestTag");
const { AppShell } = await import("./AppShell");
const { NAV } = await import("../lib/nav");

const OLD_BAR = "סביבת פיתוח: משתמשים ונתונים בדויים";
const shell = () =>
  renderToStaticMarkup(
    <AppShell label="ניווט מטפל/ת" links={NAV.therapist} displayName="דנה דמו">
      <p>תוכן</p>
    </AppShell>,
  );

beforeEach(() => {
  appEnv = TEST_ENV.APP_ENV;
});

describe("the test tag", () => {
  it("is shown in the dev environment, with the short text", () => {
    const html = renderToStaticMarkup(<TestTag />);
    expect(html).toMatch(/>טסט<\/p>/);
  });

  it("carries the old message as a tooltip and an accessible label", () => {
    const html = renderToStaticMarkup(<TestTag />);
    expect(TEST_TAG_NOTE).toBe(OLD_BAR);
    expect(html).toContain(`title="${OLD_BAR}"`);
    expect(html).toContain(`aria-label="${OLD_BAR}"`);
    expect(html).toContain('role="note"');
  });

  it("is not shown in production, and nothing of it is in the page", () => {
    appEnv = "production";
    expect(renderToStaticMarkup(<TestTag />)).toBe("");
    const html = shell();
    expect(html).not.toContain("טסט");
    expect(html).not.toContain("בדויים");
  });

  it("is in every signed-in screen once, and the full-width bar is gone", () => {
    const html = shell();
    expect(html.match(/>טסט</g)).toHaveLength(1);
    // The old text is now only the tooltip and the label, never a visible line of its own.
    expect(html).not.toContain(`>${OLD_BAR}<`);
    const css = readFileSync(new URL("./Shell.module.css", import.meta.url), "utf8");
    expect(css).not.toContain("devBand");
  });

  it("is in the login screen too", async () => {
    const { default: Login } = await import("../app/login/page");
    expect(renderToStaticMarkup(await Login({}))).toMatch(/>טסט<\/p>/);
  });

  it("is small, fixed, on the end side and uses logical properties only", () => {
    const css = readFileSync(new URL("./TestTag.module.css", import.meta.url), "utf8");
    expect(css).toMatch(/position: fixed/);
    expect(css).toMatch(/inset-block-end:/);
    expect(css).toMatch(/inset-inline-end:/);
    expect(css).not.toMatch(/\b(left|right)\b/);
  });
});
