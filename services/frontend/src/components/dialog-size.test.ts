import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// The pop-ups are 1.25 times the size of the page, and never wider than the screen. The test renderer
// has no layout, so this reads the style rules.
const DIALOGS = [
  ["the confirmation dialog", "./ConfirmDialog.module.css"],
  ["the success dialog", "../app/therapist/patients/[id]/patient.module.css"],
] as const;

const dialogRule = (file: string) => {
  const css = readFileSync(new URL(file, import.meta.url), "utf8");
  const start = css.indexOf("\n.dialog {");
  return { rule: css.slice(start, css.indexOf("}", start)), css };
};

describe.each(DIALOGS)("%s", (_, file) => {
  const { rule, css } = dialogRule(file);

  it("is wider, with a cap relative to the screen", () => {
    expect(rule).toMatch(/inline-size: min\((25|35)rem, 90vw\)/);
    expect(rule).toContain("max-inline-size: 90vw");
  });

  it("has 1.25 times the padding and text size", () => {
    expect(rule).toContain("padding: calc(var(--s5) * 1.25)");
    expect(rule).toContain("font-size: calc(var(--text-md) * 1.25)");
  });

  // Brand rule: every button is 44-46px high, in a dialog too.
  it("has buttons 46px high", () => {
    expect(css).toContain(".dialog button {\n  min-block-size: 2.875rem;");
  });

  it("uses logical properties only", () => {
    expect(css).not.toMatch(/\b(left|right|margin-left|margin-right|padding-left|padding-right)\s*:/);
  });
});
