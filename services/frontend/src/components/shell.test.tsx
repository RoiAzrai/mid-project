import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { NAV } from "../lib/nav";

let path = "/patient/booking";
vi.mock("next/navigation", () => ({ usePathname: () => path }));

const { NavLinks } = await import("./NavLinks");
const { Greeting } = await import("./Greeting");
const { DateAndClock } = await import("./Clock");

const TZ = "Asia/Jerusalem";

describe("NavLinks", () => {
  it("is a labelled landmark and marks only the open screen with aria-current", () => {
    const html = renderToStaticMarkup(<NavLinks label="ניווט מטופל/ת" links={NAV.patient} />);
    expect(html).toContain('<nav aria-label="ניווט מטופל/ת">');
    expect(html.match(/aria-current="page"/g)).toHaveLength(1);
    expect(html).toMatch(/href="\/patient\/booking"[^>]*aria-current="page"|aria-current="page"[^>]*href="\/patient\/booking"/);
    expect(html).not.toMatch(/href="\/patient"[^>]*aria-current|aria-current="page"[^>]*href="\/patient"[ >]/);
  });

  it("marks ראשי on the home", () => {
    path = "/therapist";
    const html = renderToStaticMarkup(<NavLinks label="ניווט מטפל/ת" links={NAV.therapist} />);
    expect(html.match(/aria-current="page"/g)).toHaveLength(1);
    expect(html).toMatch(/aria-current="page"[^>]*>ראשי</);
  });
});

describe("Greeting", () => {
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
