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
    expect(source.match(/buttonStyles\.secondary/g)!.length).toBe(3);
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
  it("takes the focus and is scrolled to the top of the view", () => {
    const source = read("./therapist/assistant/AssistantChat.tsx");
    expect(source).toContain('turns[turns.length - 1]?.role !== "assistant"');
    expect(source).toContain('latest.current?.scrollIntoView({ block: "start" })');
    expect(source).toContain('tabIndex={turn.role === "assistant" ? -1 : undefined}');
    expect(read("./therapist/assistant/assistant.module.css")).toMatch(/\.assistant \{\s*scroll-margin-block-start: var\(--s4\)/);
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
