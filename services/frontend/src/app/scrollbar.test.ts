import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const src = fileURLToPath(new URL("..", import.meta.url));
const globals = readFileSync(`${src}/app/globals.css`, "utf8");

describe("one scrollbar for the whole app", () => {
  it("is thin, cream and without arrows, on every scroll area, where there is no touch screen", () => {
    const block = globals.split("@media not all and (hover: none) and (pointer: coarse) {")[1] ?? "";
    expect(block).toMatch(/\n  ::-webkit-scrollbar \{\s*width: 4px;\s*height: 4px;\s*\}/);
    expect(block).toMatch(/\n  ::-webkit-scrollbar-button \{\s*display: none;/);
    expect(block).toMatch(/\n  ::-webkit-scrollbar-track \{[^}]*background: transparent;/);
    expect(block).toMatch(/\n  ::-webkit-scrollbar-thumb \{[^}]*border-radius: var\(--radius-pill\);[^}]*background: var\(--rule\);/);
    expect(block).toMatch(/@supports not selector\(::-webkit-scrollbar\) \{\s*\* \{\s*scrollbar-width: thin;\s*scrollbar-color: var\(--rule\) transparent;/);
  });

  it("is written in globals.css only", () => {
    const own = (readdirSync(src, { recursive: true }) as string[])
      .filter((file) => file.endsWith(".module.css"))
      .filter((file) => /scrollbar-(color|button|track|thumb)|scrollbar-width: thin/.test(readFileSync(`${src}/${file}`, "utf8")));
    expect(own).toEqual([]);
  });
});
