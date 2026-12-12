import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { signToken } from "../../lib/tokens";
import { jsonResponse, TEST_ENV, TEST_TOKEN_SETTINGS } from "../../test/env";

const token = signToken({ role: "patient", patientId: "patient-1", therapistId: "therapist-demo", displayName: "נועה דמו" }, TEST_TOKEN_SETTINGS);
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => ({ name: "tb_session", value: token }) }) }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {} }), redirect: () => {} }));

const { default: PatientHome } = await import("./page");

beforeEach(() => {
  for (const [key, value] of Object.entries(TEST_ENV)) vi.stubEnv(key, value);
  vi.stubGlobal("fetch", async () =>
    jsonResponse([{ slot_id: "s1", start_time: "2099-12-10T17:15:00Z", end_time: "2099-12-10T18:05:00Z", status: "booked" }]),
  );
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const GOOGLE_HREF = /href="(https:\/\/calendar\.google\.com\/calendar\/render[^"]*)"/;

describe("the upcoming appointments row", () => {
  const html = async () => renderToStaticMarkup(await PatientHome());

  it("has the two icon buttons, named and titled, and none of the three text links", async () => {
    const out = await html();
    // Each name carries the appointment as the row shows it, so several rows can be told apart.
    const when = out.match(/<span class="[^"]*day[^"]*">([^<]+)<\/span>/)![1] + ", 19:15–20:05";
    const google = out.match(/<a[^>]*aria-label="([^"]+)"[^>]*title="([^"]+)"/)!;
    expect([google[1], google[2]]).toEqual([`הוספה ליומן Google: ${when}`, `הוספה ליומן Google: ${when}`]);
    const cancel = out.match(/<button[^>]*aria-label="(ביטול התור[^"]*)"[^>]*title="([^"]+)"/)!;
    expect([cancel[1], cancel[2]]).toEqual([`ביטול התור: ${when}`, `ביטול התור: ${when}`]);
    for (const gone of ["הוסף ליומן Google", "הורדה כקובץ", ".ics", "download="]) expect(out).not.toContain(gone);
    expect(out).not.toMatch(/>ביטול התור</);
  });

  it("keeps the Google link as it was: same address, a new tab, noopener", async () => {
    const out = await html();
    const link = out.match(/<a[^>]*aria-label="הוספה ליומן Google: [^"]*"[^>]*>/)![0];
    const { googleCalendarUrl } = await import("../../lib/calendar");
    const expected = googleCalendarUrl({ slotId: "s1", startIso: "2099-12-10T17:15:00Z", endIso: "2099-12-10T18:05:00Z", therapistName: null });
    expect(link.match(GOOGLE_HREF)![1].replaceAll("&amp;", "&")).toBe(expected);
    expect(link).toContain('target="_blank"');
    expect(link).toContain('rel="noopener noreferrer"');
  });

  it("draws the Tabler calendar-plus icon, hidden from screen readers, with no G badge and no Google logo colours", async () => {
    const out = await html();
    const link = out.slice(out.indexOf('aria-label="הוספה ליומן Google'), out.indexOf("</a>", out.indexOf('aria-label="הוספה ליומן Google')));
    expect(link).toContain('aria-hidden="true"');
    expect(link).toContain('d="M12.5 21h-6.5a2 2 0 0 1 -2 -2v-12a2 2 0 0 1 2 -2h12a2 2 0 0 1 2 2v5"');
    expect(link).toContain('d="M19 16v6"');
    expect(link).not.toContain("<text");
    const css = readFileSync(new URL("../../components/CalendarLinks.module.css", import.meta.url), "utf8");
    expect(css).not.toMatch(/\.badge/);
    expect(css).not.toMatch(/#(4285f4|ea4335|fbbc05|34a853)/i);
  });

  it("puts the date and time and the two buttons in one row", async () => {
    const out = await html();
    const row = out.slice(out.indexOf("<li"), out.indexOf("</li>"));
    expect(row.indexOf("19:15–20:05")).toBeLessThan(row.indexOf('aria-label="הוספה ליומן Google: '));
    expect(row.indexOf('aria-label="הוספה ליומן Google: ')).toBeLessThan(row.indexOf('aria-label="ביטול התור: '));
  });

  it("has the tap size on phones and 36px on wide screens", () => {
    const css = readFileSync(new URL("./appointments.module.css", import.meta.url), "utf8");
    expect(css).toMatch(/\.iconButton \{[^}]*min-inline-size: 2\.25rem/);
    expect(css).toMatch(/@media \(max-width: 52rem\)\s*\{\s*\.iconButton \{\s*min-inline-size: var\(--tap\)/);
  });
});

describe("the patient home", () => {
  it("shows a time range left to right, so the start reads first", async () => {
    expect(renderToStaticMarkup(await PatientHome())).toContain('<bdi dir="ltr">19:15–20:05</bdi>');
  });
});
