import { existsSync, readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { NAV } from "../lib/nav";
import { TEST_ENV } from "../test/env";

let path = "/patient/booking";
vi.mock("next/navigation", () => ({ usePathname: () => path, useRouter: () => ({ back: () => {}, push: () => {} }) }));
// The shell's logout button needs only a function here.
vi.mock("../app/login/actions", () => ({ logout: async () => {} }));

const { NavLinks } = await import("./NavLinks");
const { Greeting } = await import("./Greeting");
const { DateAndClock } = await import("./Clock");
const { AppShell } = await import("./AppShell");

const TZ = "Asia/Jerusalem";

describe("NavLinks", () => {
  it("is a labelled landmark and marks only the open screen with aria-current", () => {
    const html = renderToStaticMarkup(<NavLinks label="ניווט מטופל/ת" links={NAV.patient} />);
    expect(html).toContain('<nav aria-label="ניווט מטופל/ת">');
    expect(html.match(/aria-current="page"/g)).toHaveLength(1);
    expect(html).toMatch(/href="\/patient\/booking"[^>]*aria-current="page"|aria-current="page"[^>]*href="\/patient\/booking"/);
    expect(html).not.toMatch(/href="\/patient"[^>]*aria-current|aria-current="page"[^>]*href="\/patient"[ >]/);
  });

  it("marks מסך ראשי on the home", () => {
    path = "/therapist";
    const html = renderToStaticMarkup(<NavLinks label="ניווט מטפל/ת" links={NAV.therapist} />);
    expect(html.match(/aria-current="page"/g)).toHaveLength(1);
    expect(html).toMatch(/aria-current="page"[^>]*>מסך ראשי</);
  });

  // The options sit under a button heading. On other screens the section is closed and its links are not rendered.
  it("keeps the אפשרויות section closed on other screens: its links are not rendered at all", () => {
    path = "/therapist";
    const html = renderToStaticMarkup(<NavLinks label="ניווט מטפל/ת" links={NAV.therapist} />);
    expect(html).toMatch(/<button type="button"[^>]*aria-expanded="false"[^>]*>(?:(?!<\/button>).)*>אפשרויות</);
    expect(html).not.toContain("עריכת זמינות");
    expect(html).not.toContain("ניהול מקורות רפואיים");
    expect(html.indexOf(">Togepy<")).toBeLessThan(html.indexOf(">אפשרויות<"));
  });

  // Named: the section opens by itself on its own screens and on a deeper page of them.
  it.each(["/therapist/availability", "/therapist/medical-sources", "/therapist/medical-sources/x"])(
    "opens the section on %s, and its button controls the list",
    (open) => {
      path = open;
      const html = renderToStaticMarkup(<NavLinks label="ניווט מטפל/ת" links={NAV.therapist} />);
      expect(html).toContain('aria-expanded="true"');
      // The first aria-controls is the phone menu button's; the section button is inside the nav.
      const controls = html.slice(html.indexOf("<nav")).match(/aria-controls="([^"]+)"/)![1];
      expect(html).toContain(`<ul id="${controls}"`);
      expect(html).toMatch(/aria-current="page"[^>]*>(עריכת זמינות|ניהול מקורות רפואיים)</);
    },
  );

  it("hides the chevron from screen readers, so the button's name is the section name", () => {
    path = "/therapist/availability";
    const html = renderToStaticMarkup(<NavLinks label="ניווט מטפל/ת" links={NAV.therapist} />);
    expect(html).toMatch(/<svg[^>]*aria-hidden="true"[^>]*focusable="false"/);
  });
});

describe("AppShell", () => {
  // The test tag reads the settings.
  beforeAll(() => {
    for (const [key, value] of Object.entries(TEST_ENV)) vi.stubEnv(key, value);
  });
  afterAll(() => {
    vi.unstubAllEnvs();
  });

  const html = () =>
    renderToStaticMarkup(
      <AppShell label="ניווט מטפל/ת" links={NAV.therapist} displayName="דנה דמו">
        <p>תוכן</p>
      </AppShell>,
    );

  it("starts with a skip link: nothing that takes the keyboard comes before it", () => {
    const first = html().match(/<(a|button|input|select|textarea)\b[^>]*>[^<]*/)![0];
    expect(first).toContain('href="#main-content"');
    expect(first).toMatch(/>דילוג לתוכן הראשי$/);
  });

  // Named: sign out is an icon-only button found by its accessible name, still a form submit of the same action.
  it("test_logout_is_an_icon_button_named יציאה, with the same title, and no text link", () => {
    const out = html();
    const buttons = [...out.matchAll(/<button[^>]*aria-label="יציאה"[^>]*>/g)].map((m) => m[0]);
    expect(buttons).toHaveLength(2); // the top bar and the narrow header; CSS shows one
    for (const button of buttons) {
      expect(button).toContain('type="submit"');
      expect(button).toContain('title="יציאה"');
    }
    expect(out).not.toMatch(/>יציאה</); // no visible text
    expect(out).not.toMatch(/<a[^>]*>\s*יציאה/);
    expect(out.match(/<form/g)).toHaveLength(2);
  });

  it("draws the Tabler logout icon, not mirrored", () => {
    const out = html();
    expect(out.match(/d="M14 8v-2a2 2 0 0 0 -2 -2h-7a2 2 0 0 0 -2 2v12a2 2 0 0 0 2 2h7a2 2 0 0 0 2 -2v-2"/g)).toHaveLength(2);
    expect(out.match(/d="M9 12h12l-3 -3"/g)).toHaveLength(2);
    expect(out.match(/d="M18 15l3 -3"/g)).toHaveLength(2);
  });

  it("test_logout_icon_is_mirrored_for_rtl_in_both_buttons", () => {
    const out = html();
    const buttons = [...out.matchAll(/<button[^>]*aria-label="יציאה"[^>]*>.*?<\/button>/g)].map((m) => m[0]);
    expect(buttons).toHaveLength(2);
    for (const button of buttons) expect(button).toMatch(/<svg[^>]*style="transform:scaleX\(-1\)"/);
  });

  it("draws the narrow header's sign-out inside the sidebar, after the menu button", () => {
    const out = html();
    const sidebar = out.slice(out.indexOf("sidebar"), out.indexOf("<header"));
    expect(sidebar.indexOf("תפריט")).toBeLessThan(sidebar.indexOf('aria-label="יציאה"'));
    expect(out.slice(out.indexOf("<header"), out.indexOf("</header>"))).toContain('aria-label="יציאה"');
  });

  it("points the skip link at the main content, which can take the focus", () => {
    const main = html().match(/<main[^>]*>/)![0];
    expect(main).toContain('id="main-content"');
    expect(main).toContain('tabindex="-1"');
  });
});

// Decision 51: the in-app back arrow is gone; the browser's own Back is the only way back.
describe("no back button", () => {
  // The test tag reads the settings.
  beforeAll(() => {
    for (const [key, value] of Object.entries(TEST_ENV)) vi.stubEnv(key, value);
  });
  afterAll(() => {
    vi.unstubAllEnvs();
  });

  it("test_D2_no_back_button_is_rendered_on_any_page_of_either_shell", () => {
    for (const [role, home] of [["therapist", "/therapist"], ["patient", "/patient"]] as const) {
      for (const inner of [`${home}/notes`, `${home}/patients/p1/new`, `${home}/assistant`, home]) {
        path = inner;
        const html = renderToStaticMarkup(
          <AppShell label="x" links={NAV[role]} displayName="נועה דמו">
            <p>תוכן</p>
          </AppShell>,
        );
        expect(html).not.toMatch(/aria-label="חזרה"/);
        expect(html).not.toMatch(/<button[^>]*title="חזרה"/);
      }
    }
  });

  it("test_D2_the_back_button_component_and_its_history_memory_are_gone_from_the_source", () => {
    expect(existsSync(new URL("./BackButton.tsx", import.meta.url))).toBe(false);
    expect(existsSync(new URL("./BackButton.module.css", import.meta.url))).toBe(false);
    expect(existsSync(new URL("../lib/back-stack.ts", import.meta.url))).toBe(false);
    expect(readFileSync(new URL("./AppShell.tsx", import.meta.url), "utf8")).not.toMatch(/BackButton|back-stack/);
  });
});

describe("Greeting", () => {
  // Decision B of docs/cognito-plan.md: Cognito does not tell the last login, so nothing is claimed.
  it("has no last login line when the time is not known", () => {
    const html = renderToStaticMarkup(<Greeting displayName="נועה דמו" previousLoginAt={undefined} timeZone={TZ} />);
    expect(html).toContain("נועה דמו");
    expect(html).not.toMatch(/התחברות אחרונה|הכניסה הראשונה/);
  });

  it("greets by display name", () => {
    const html = renderToStaticMarkup(<Greeting displayName="נועה דמו" previousLoginAt={null} timeZone={TZ} />);
    expect(html).toContain("שלום נועה דמו");
  });

  it("says it is the first login when there is no previous one", () => {
    const html = renderToStaticMarkup(<Greeting displayName="נועה דמו" previousLoginAt={null} timeZone={TZ} />);
    expect(html).toContain("זו הכניסה הראשונה שלך");
    expect(html).not.toContain("התחברות אחרונה");
  });

  it("shows the previous login in APP_TIME_ZONE", () => {
    const html = renderToStaticMarkup(
      <Greeting displayName="נועה דמו" previousLoginAt="2026-12-03T08:30:00Z" timeZone={TZ} />,
    );
    expect(html).toContain("התחברות אחרונה: יום חמישי, 3 בדצמבר 2026 · <bdi>10:30</bdi>");
    expect(html).not.toContain("הכניסה הראשונה");
  });

  it("draws the clock line date first, with the time isolated in <bdi>", () => {
    const html = renderToStaticMarkup(<DateAndClock date={new Date("2026-12-07T08:42:00Z")} timeZone={TZ} />);
    expect(html).toBe("יום שני, 7 בדצמבר 2026 · <bdi>10:42</bdi>");
  });

  it("shows the last login date first, then the time in <bdi> (summer, DST)", () => {
    const html = renderToStaticMarkup(
      <Greeting displayName="נועה דמו" previousLoginAt="2027-06-10T07:41:00Z" timeZone={TZ} />,
    );
    expect(html).toContain("התחברות אחרונה: יום חמישי, 10 ביוני 2027 · <bdi>10:41</bdi>");
  });

  // Named: the clock is not drawn on the server, so it cannot differ from the browser's (hydration).
  it("draws no date or time on the server for the clock", () => {
    const html = renderToStaticMarkup(<Greeting displayName="נועה דמו" previousLoginAt={null} timeZone={TZ} />);
    expect(html).not.toMatch(/\d{2}:\d{2}/);
  });
});
