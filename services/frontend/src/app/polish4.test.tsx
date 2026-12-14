// UI polish, round 4: the action row, the summary toggle, the focus frame, seven days on a narrow screen.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const block = (css: string, selector: string) => {
  const start = css.indexOf(`${selector} {`);
  return css.slice(start, css.indexOf("}", start));
};

describe("the summary toggle", () => {
  const css = read("./therapist/patients/[id]/patient.module.css");

  it("is at least the tap size, and rotates its chevron when open", () => {
    expect(block(css, ".toggle")).toContain("min-inline-size: var(--tap)");
    expect(css).toMatch(/\.toggle\[aria-expanded="true"\] \.chevron\s*\{\s*transform: rotate\(180deg\)/);
  });

  it("test_toggle_motion_is_off_for_reduced_motion", () => {
    const reduced = css.slice(css.indexOf("@media (prefers-reduced-motion: reduce)"));
    expect(reduced).toMatch(/\.chevron\s*\{\s*transition: none/);
  });

  it("is a secondary button, not the underlined text button", () => {
    const source = read("./therapist/patients/[id]/TherapistNoteList.tsx");
    const toggle = source.slice(source.indexOf("className={styles.toggle}") - 80, source.indexOf("</Button>", source.indexOf("className={styles.toggle}")));
    expect(toggle).toContain('variant="secondary"');
    expect(toggle).not.toContain("quiet");
    expect(toggle).toContain('title="תוכן הסיכום"');
  });
});

describe("the action row of an open summary", () => {
  const css = read("./therapist/patients/[id]/patient.module.css");

  it("is one wrapping flex row with one button size and no wrapping labels", () => {
    expect(block(css, ".noteActions")).toMatch(/display: flex;[\s\S]*flex-wrap: wrap/);
    const buttons = block(css, ".noteActions > button,\n.noteActions > .share > button");
    for (const part of ["min-block-size: var(--tap)", "font-size: var(--text-sm)", "white-space: nowrap", "border-radius: var(--radius-control)"]) {
      expect(buttons).toContain(part);
    }
  });
});

describe("the focus frame", () => {
  it("test_main_has_no_frame_after_a_click_but_controls_keep_theirs", () => {
    expect(block(read("../components/Shell.module.css"), ".main:focus-visible")).toContain("outline: none");
    expect(block(read("./globals.css"), ":focus-visible")).toContain("outline: var(--focus)");
  });
});

describe("seven days on a narrow screen", () => {
  it("stacks the days when the grid is narrower than 44rem, wherever the sidebar leaves it", () => {
    const css = read("../components/ScheduleGrid.module.css");
    expect(css).toContain("container-type: inline-size");
    const narrow = css.slice(css.indexOf("@container (max-width: 44rem)"));
    expect(narrow).toMatch(/\.seven,\s*\.seven \.day\s*\{\s*display: block/);
    expect(narrow).toContain(".seven .axis");
  });

  it("marks today with existing tokens only", () => {
    const css = read("../components/ScheduleGrid.module.css");
    const today = css.slice(css.indexOf("/* Today,"), css.indexOf(".cells {"));
    expect(today).toContain("var(--clay)");
    expect(today).not.toMatch(/#[0-9a-f]{3,6}\b/i);
  });
});

describe("the sign-out button", () => {
  const css = read("../components/Shell.module.css");
  const narrow = css.slice(css.indexOf("@media (max-width: 52rem)"));
  const wide = css.slice(0, css.indexOf("@media (max-width: 52rem)"));

  it("shows exactly one copy per size: the other is display: none, so it is not in the accessibility tree", () => {
    expect(wide).toMatch(/\.logoutHeader \{\s*display: none/);
    expect(narrow).toMatch(/\.logoutBar \{\s*display: none/);
    expect(narrow).toMatch(/\.logoutHeader \{\s*display: block/);
  });

  it("is 36px on wide screens and the tap size on narrow ones, after the menu button", () => {
    expect(block(wide, ".logoutButton")).toContain("min-inline-size: 2.25rem");
    expect(narrow).toMatch(/\.logoutButton \{\s*min-inline-size: var\(--tap\);\s*min-block-size: var\(--tap\)/);
    // R7: menu first (order 0), then the logo (1), then sign-out (2) at the end, then the opened panel (3).
    expect(narrow).toMatch(/\.logoutHeader \{[^}]*order: 2/);
    expect(narrow).toMatch(/\.panel \{\s*order: 3/);
  });
});

describe("the upload form of the sources page", () => {
  const source = read("./therapist/medical-sources/UploadForm.tsx");

  it("lists the title first and the file below it, in one full-width column", () => {
    expect(source.indexOf("<Field")).toBeGreaterThan(-1);
    expect(source.indexOf("<Field")).toBeLessThan(source.indexOf("<FileField"));
    const css = read("./therapist/medical-sources/medical-sources.module.css");
    expect(block(css, ".uploadGrid")).toContain("grid-template-columns: minmax(0, 1fr)");
    expect(block(css, ".uploadGrid > div")).toContain("max-inline-size: none");
  });

  it("has no collapsible help, and no styles or text left for it", () => {
    expect(source).not.toContain("<details");
    expect(read("../lib/medical-sources.ts")).not.toContain("SOURCE_HINT");
    expect(read("./therapist/medical-sources/medical-sources.module.css")).not.toMatch(/\.hint|\.example/);
  });

  it("reads the file types as words: PDF, MD or TXT", async () => {
    const { SOURCE_TEXT } = await import("../lib/medical-sources");
    expect(SOURCE_TEXT.file).toBe("קובץ (PDF, MD או TXT)");
    const { acceptText } = await import("../components/FileField");
    expect(acceptText(".md,.txt,.pdf")).toBe("MD, TXT, PDF");
  });

  it("shows a stronger dashed border and a tint while a file is dragged over", () => {
    const css = read("../components/FileField.module.css");
    const over = block(css, '.field[data-dragging="true"] .drop,\n.field[data-dragging="true"] .chosen');
    expect(over).toContain("border-style: dashed");
    expect(over).toContain("var(--harbor)");
    expect(over).toContain("var(--mist)");
  });
});
