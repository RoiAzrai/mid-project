// R4: the back button. Real behaviour (history, a phone) is in the browser pass; here the markup and the sources.
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

let path = "/therapist/patients";
vi.mock("next/navigation", () => ({ usePathname: () => path, useRouter: () => ({ back: () => {}, push: () => {} }) }));

const { BackButton } = await import("./BackButton");
const read = (name: string) => readFileSync(new URL(name, import.meta.url), "utf8");

describe("the back button", () => {
  it("test_R4_is_an_icon_only_button_named חזרה_with_a_tooltip_and_no_text", () => {
    path = "/therapist/patients";
    const html = renderToStaticMarkup(<BackButton home="/therapist" />);
    expect(html).toMatch(/^<button type="button"[^>]*aria-label="חזרה"[^>]*title="חזרה"/);
    expect(html.replace(/<svg.*<\/svg>/, "").replace(/<[^>]+>/g, "")).toBe("");
    expect(html).toContain("<svg");
    expect(html).toContain('aria-hidden="true"');
  });

  it("test_R4_is_not_drawn_on_the_home_screen", () => {
    path = "/therapist";
    expect(renderToStaticMarkup(<BackButton home="/therapist" />)).toBe("");
    path = "/patient";
    expect(renderToStaticMarkup(<BackButton home="/patient" />)).toBe("");
  });

  it("test_R4_is_drawn_on_every_other_page_of_both_roles", () => {
    for (const [p, home] of [["/therapist/patients/p1/new", "/therapist"], ["/therapist/assistant", "/therapist"], ["/patient/notes", "/patient"]]) {
      path = p;
      expect(renderToStaticMarkup(<BackButton home={home} />)).toContain('aria-label="חזרה"');
    }
  });

  it("test_R4_never_signs_out_goes_to_the_previous_page_or_home_and_is_in_every_shell", () => {
    const source = read("./BackButton.tsx");
    expect(source).not.toMatch(/logout|signout|sign-out|<form|action=/i);
    expect(source).toContain("router.back()");
    expect(source).toContain("router.push(home)");
    expect(source).toMatch(/type="button"/);
    // It sits in the main area of the shell, outside both sign-out forms.
    const shell = read("./AppShell.tsx");
    expect(shell).toMatch(/<main[^>]*>\s*<BackButton home=\{links\[0\]\.href\} \/>/);
  });

  it("test_R4_works_on_a_phone_44px_tap_area_and_logical_css_only", () => {
    const css = read("./BackButton.module.css");
    expect(css).toContain("min-inline-size: var(--tap)");
    expect(css).toContain("min-block-size: var(--tap)");
    expect(css).not.toMatch(/(^|[\s;{])(left|right)\s*:/m);
    // The arrow points right: a path that ends with its head at the right-hand end of the line.
    expect(read("./BackButton.tsx")).toContain('M5 12h14M13 6l6 6-6 6');
  });
});
