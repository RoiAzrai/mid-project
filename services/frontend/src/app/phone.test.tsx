// Phone adaptation (owner request 11-12-2026, from the mobile audit). One named test per item.
// The project has no DOM test library: markup is rendered, CSS and sources are read, and the real
// behaviour (opening, Escape, focus) is checked in the browser pass.
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { NAV } from "../lib/nav";

vi.mock("next/navigation", () => ({ usePathname: () => "/therapist" }));
const { NavLinks } = await import("../components/NavLinks");

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
/** The rules inside the first @media block of a file that has the given query. */
const inMedia = (css: string, query: string) => {
  const start = css.indexOf(`@media (${query})`);
  expect(start).toBeGreaterThan(-1);
  return css.slice(start);
};

describe("item 1: the phone menu", () => {
  it("is closed by default, a labelled button that controls the panel with the nav inside", () => {
    const html = renderToStaticMarkup(<NavLinks label="ניווט מטפל/ת" links={NAV.therapist} />);
    expect(html).toMatch(/<button[^>]*class="[^"]*menuButton[^"]*"[^>]*aria-expanded="false"[^>]*aria-controls="([^"]+)"/);
    const panel = html.match(/aria-controls="([^"]+)"/)![1];
    expect(html).toContain(`<div id="${panel}"`);
    expect(html).toContain('data-open="false"');
    expect(html).toContain(">תפריט</button>");
    expect(html).toContain('<nav aria-label="ניווט מטפל/ת">');
  });

  it("closes on a chosen link and on Escape, and the secondary toggle stays inside", () => {
    const source = read("../components/NavLinks.tsx");
    expect(source).toMatch(/className=\{styles\.link\} onClick=\{\(\) => setMenuOpen\(false\)\}/);
    expect(source).toContain('event.key !== "Escape"');
    expect(source).toContain("menuButton.current?.focus()");
    expect(source.indexOf("styles.section")).toBeGreaterThan(source.indexOf("<nav"));
  });

  it("shows the button and hides a closed panel only below 52rem; wide screens are unchanged", () => {
    const css = read("../components/Shell.module.css");
    const before = css.slice(0, css.indexOf("@media (max-width: 52rem)"));
    expect(before).toMatch(/\.menuButton \{\s*display: none;/);
    expect(before).not.toContain("data-open");
    const narrow = inMedia(css, "max-width: 52rem");
    expect(narrow).toMatch(/\.panel\[data-open="false"\] \{\s*display: none;/);
    expect(narrow).toMatch(/\.menuButton \{\s*display: inline-flex;[^}]*min-block-size: var\(--tap\)/);
    expect(narrow).not.toMatch(/\b(left|right)\b/);
  });
});

describe("item 2: the test tag on a phone", () => {
  it("is a thin strip in the flow below 48rem that shows its note as text", () => {
    const css = read("../components/TestTag.module.css");
    const narrow = inMedia(css, "max-width: 48rem");
    expect(narrow).toContain("position: static");
    expect(narrow).toContain('content: " · " attr(title)');
    expect(css.slice(0, css.indexOf("@media"))).toContain("position: fixed");
  });
});

describe("item 3: the summary card buttons", () => {
  it("keep 12px between ערוך and מחק", () => {
    const css = read("./therapist/patients/[id]/patient.module.css");
    expect(css).toMatch(/\.share > button \+ button \{\s*margin-inline-start: var\(--s3\);/);
    expect(read("../app/globals.css")).toMatch(/--s3: 12px/);
  });
});

describe("item 4: the buttons under a chat answer", () => {
  it("share one row that wraps, one button style, and the brief's patient link is a button too", () => {
    const css = read("./therapist/assistant/assistant.module.css");
    expect(css).toMatch(/\.actionRow \{\s*display: flex;\s*flex-wrap: wrap;/);
    expect(css).toMatch(/\.actionRow > \.action \{[^}]*white-space: nowrap;/);
    expect(css).toMatch(/\.actionLabel \{[^}]*text-overflow: ellipsis;/);
    const source = read("./therapist/assistant/AssistantChat.tsx");
    expect(source).not.toContain("tap-link");
    expect(source.match(/buttonStyles\.secondary/g)!.length).toBe(1);
  });
});

describe("item 5: the booking week buttons", () => {
  it("share one row below 52rem", () => {
    const css = inMedia(read("./patient/booking/booking.module.css"), "max-width: 52rem");
    expect(css).toMatch(/\.weekNav \{\s*flex-wrap: nowrap;/);
    expect(css).toMatch(/\.navLink \{\s*flex: 1 1 0;/);
  });
});

describe("item 6: a new chat answer", () => {
  // Decision 59: the chat scrolls inside its window; the page is never scrolled.
  it("takes the focus and scrolls the chat window to the end only when it was already there", () => {
    const source = read("./therapist/assistant/AssistantChat.tsx");
    expect(source).not.toContain("scrollIntoView");
    expect(source).toContain("latest.current?.focus({ preventScroll: true })");
    expect(source).toContain("if (!conversation.scroll().atEnd) return;");
    expect(source).toContain('tabIndex={turn.role === "assistant" ? -1 : undefined}');
  });
});

describe("item 7: the sources as cards on a phone", () => {
  it("keeps the table and the danger button, and turns each row into a card below 52rem", () => {
    const source = read("./therapist/medical-sources/SourcesScreen.tsx");
    expect(source).toContain("<table");
    expect(source).toMatch(/variant="danger"[\s\S]{0,200}מחיקה/);
    const css = read("./therapist/medical-sources/medical-sources.module.css");
    const narrow = inMedia(css, "max-width: 52rem");
    expect(narrow).toMatch(/\.table tr,\s*\.table td \{\s*display: block;/);
    expect(narrow).toMatch(/\.table thead,\s*\.table \.cellExtra \{\s*display: none;/);
    expect(narrow).toMatch(/\.table caption \{\s*display: block;/);
    expect(narrow).toContain('content: "הועלה בתאריך: "');
    expect(css.slice(0, css.indexOf("@media"))).not.toContain("display: block");
  });
});

// R7 (decision 50). The reported bug: on a phone, tapping an item of the "תפריט" menu signed the user out. A real
// phone-size browser pass (touch taps, 390px) did not reproduce it with this code, and nothing in the menu can call
// sign-out. These tests keep it that way, and pin the new layout.
describe("R7: the phone menu", () => {
  const nav = read("../components/NavLinks.tsx");

  it("test_R7_rendering_the_mobile_menu_makes_no_logout_request", () => {
    const html = renderToStaticMarkup(<NavLinks label="ניווט מטפל/ת" links={NAV.therapist} />);
    expect(html).not.toMatch(/<form|logout|signout|sign-out|יציאה|formaction|action=/i);
    expect(nav).not.toMatch(/logout|login\/actions|endSession|"use server"|<form|action=|fetch\(|router\./i);
    // The only buttons are the menu button and a section toggle: both type="button", so none can submit anything.
    for (const tag of html.match(/<button[^>]*>/g) ?? []) expect(tag).toContain('type="button"');
  });

  it("test_R7_tapping_an_item_navigates_to_its_href_without_logout", () => {
    const html = renderToStaticMarkup(<NavLinks label="ניווט מטפל/ת" links={NAV.therapist} />);
    // A real link to a real page: no sign-out route among them.
    const hrefs = [...html.matchAll(/<a [^>]*href="([^"]+)"/g)].map((match) => match[1]);
    expect(hrefs).toContain("/therapist/patients");
    for (const href of hrefs) expect(href).toMatch(/^\/therapist(\/|$)/);
    // The click handler only closes the menu: it does not stop the navigation.
    expect(nav).toMatch(/onClick=\{\(\) => setMenuOpen\(false\)\}/);
    expect(nav).not.toMatch(/preventDefault|stopPropagation/);
  });

  it("test_R7_a_tap_outside_closes_the_list_on_click_and_never_on_touch_start", () => {
    expect(nav).toContain('document.addEventListener("click", onClick)');
    expect(nav).not.toMatch(/pointerdown|touchstart|mousedown/);
    expect(nav).toMatch(/menuButton\.current\?\.contains\(target\) \|\| panel\.current\?\.contains\(target\)/);
  });

  it("test_R7_the_row_is_menu_then_logo_then_logout_at_the_end_with_logical_css", () => {
    const css = read("../components/Shell.module.css");
    const narrow = inMedia(css, "max-width: 52rem");
    expect(narrow).toMatch(/\.menuButton \{\s*order: 0;\s*margin-inline-end: auto;/);
    expect(narrow).toMatch(/\.sidebar \.brand \{\s*order: 1;/);
    expect(narrow).toMatch(/\.logoutHeader \{\s*display: block;\s*order: 2;/);
    expect(narrow).not.toMatch(/\.sidebar \.brand \{\s*flex: 1/);
    expect(narrow).not.toMatch(/(^|[\s;{])(left|right|margin-left|margin-right)\s*:/m);
    // Wide screens keep their layout: no rule outside the media query orders the row.
    expect(css.slice(0, css.indexOf("@media (max-width: 52rem)"))).not.toMatch(/\border:/);
  });
});
