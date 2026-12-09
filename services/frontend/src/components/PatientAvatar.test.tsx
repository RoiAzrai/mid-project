import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { PatientAvatar } from "./PatientAvatar";

const render = (props: Parameters<typeof PatientAvatar>[0] = {}) => renderToStaticMarkup(<PatientAvatar {...props} />);

describe("the patient avatar", () => {
  it("is a labelled image for a female patient, with the feminine silhouette's hair", () => {
    const html = render({ gender: "female" });
    expect(html).toContain('role="img"');
    expect(html).toContain('aria-label="מטופלת"');
    expect(html).toMatch(/female/);
    expect(html).toMatch(/<path class="[^"]*hair/);
  });

  it("is a labelled image for a male patient, without hair", () => {
    const html = render({ gender: "male" });
    expect(html).toContain('aria-label="מטופל"');
    expect(html).not.toContain('aria-label="מטופלת"');
    expect(html).toMatch(/male/);
    expect(html).not.toMatch(/female/);
    expect(html).not.toMatch(/hair/);
  });

  it("is a neutral grey circle with the plain silhouette when the gender is unknown", () => {
    for (const props of [{}, { gender: null }]) {
      const html = render(props);
      expect(html).toContain('aria-label="מטופל/ת"');
      expect(html).toMatch(/unknown/);
      expect(html).not.toMatch(/hair/);
    }
  });

  it("hides the silhouette from screen readers, so only the label is read", () => {
    expect(render({ gender: "female" })).toMatch(/<svg[^>]*aria-hidden="true"/);
  });

  it("has a small and a medium size, medium by default", () => {
    expect(render({ gender: "male" })).toMatch(/md/);
    expect(render({ gender: "male", size: "sm" })).toMatch(/sm/);
  });

  it("uses soft, distinct tints for each gender, and logical properties only", () => {
    const css = readFileSync(new URL("./PatientAvatar.module.css", import.meta.url), "utf8");
    const fill = (name: string) => css.match(new RegExp(`\\.${name} \\{[^}]*--avatar-bg: (#[0-9a-f]{6});`))?.[1];
    const [female, male, unknown] = ["female", "male", "unknown"].map(fill);
    expect(female).toBeDefined();
    expect(male).toBeDefined();
    expect(unknown).toBeDefined();
    expect(new Set([female, male, unknown]).size).toBe(3);
    expect(css).toMatch(/\.sm \{[^}]*inline-size: 28px;[^}]*block-size: 28px;/);
    expect(css).toMatch(/\.md \{[^}]*inline-size: 40px;[^}]*block-size: 40px;/);
    expect(css).not.toMatch(/\b(left|right)\b/);
  });
});
