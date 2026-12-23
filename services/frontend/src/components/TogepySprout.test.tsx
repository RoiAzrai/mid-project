// Togepy's avatar, the potted sprout: its art, where it stands and how it moves.
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { Thinking } from "./Thinking";
import { TogepySprout } from "./TogepySprout";

const read = (name: string) => readFileSync(new URL(name, import.meta.url), "utf8");

describe("the sprout", () => {
  it("is a decorative drawing of the asked size", () => {
    const html = renderToStaticMarkup(<TogepySprout size={32} />);
    expect(html).toMatch(/^<svg[^>]*aria-hidden="true"[^>]*focusable="false"/);
    expect(html).toContain('viewBox="0 0 132 132"');
    expect(html).toContain('width="32" height="32"');
  });

  it("draws the background, stem, leaves, pot, rim, eyes and mouth", () => {
    const html = renderToStaticMarkup(<TogepySprout size={40} />);
    for (const part of [
      '<circle cx="66" cy="66" r="66" fill="#2e5566"',
      'd="M66 56 L66 28"',
      'd="M66 36 C48 14 30 22 26 28 C38 44 56 46 66 36Z" fill="#8fb3a0"',
      'd="M66 32 C82 6 104 12 108 18 C98 36 78 42 66 32Z" fill="#a9cbb5"',
      'd="M29 64 L103 64 L92 110 Q66 122 40 110Z" fill="#e3a887"',
      '<rect x="23" y="52" width="86" height="16" rx="6" fill="#f2c4a8"',
      '<circle cx="53" cy="84" r="5"',
      '<circle cx="79" cy="84" r="5"',
      'd="M57 96 Q66 105 75 96" fill="none" stroke="#2e3b42" stroke-width="3.5" stroke-linecap="round"',
    ])
      expect(html).toContain(part);
  });

  it("stands still unless asked to blink or hop", () => {
    const classes = (html: string) => /^<svg[^>]*class="([^"]*)"/.exec(html)![1];
    expect(classes(renderToStaticMarkup(<TogepySprout size={32} />))).not.toMatch(/blink|hop/);
    expect(classes(renderToStaticMarkup(<TogepySprout size={32} blink />))).toMatch(/blink/);
    expect(classes(renderToStaticMarkup(<TogepySprout size={32} hop />))).toMatch(/hop/);
  });
});

describe("where the sprout stands", () => {
  it("hops in the loading bubble, beside the three dots, without blinking", () => {
    const html = renderToStaticMarkup(<Thinking label="x" />);
    expect(html).toMatch(/<svg[^>]*class="[^"]*hop/);
    expect(html).not.toMatch(/<svg[^>]*class="[^"]*blink/);
    expect(html.match(/<i><\/i>/g)).toHaveLength(3);
  });

  it("is 40px in the loading bubble, as on the replies", () => {
    expect(renderToStaticMarkup(<Thinking label="x" />)).toContain('width="40" height="40"');
  });

  it("blinks in the chat header, at the same size as before", () => {
    expect(read("../app/therapist/assistant/ChatHeader.tsx")).toContain("<TogepySprout size={40} blink />");
  });

  it("is not the brand logo: the menu and the login screen keep theirs", () => {
    for (const file of ["./AppShell.tsx", "../app/login/page.tsx"]) {
      expect(read(file)).toContain("<Logo");
      expect(read(file)).not.toContain("TogepySprout");
    }
  });
});

describe("the movement", () => {
  const css = () => read("./TogepySprout.module.css");

  it("blinks every few seconds and hops once a second", () => {
    const seconds = Number(/\.blink \.eyes \{[^}]*animation: blink (\d+)s/.exec(css())![1]);
    expect(seconds).toBeGreaterThanOrEqual(3);
    expect(seconds).toBeLessThanOrEqual(5);
    expect(css()).toMatch(/\.hop \.character \{[^}]*animation: hop 1s [^;]*infinite/);
  });

  it("moves nothing for a reader who asked for less motion", () => {
    expect(css()).toMatch(/@media \(prefers-reduced-motion: reduce\) \{\s*\.blink \.eyes,\s*\.hop \.character \{\s*animation: none;/);
  });
});
