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
