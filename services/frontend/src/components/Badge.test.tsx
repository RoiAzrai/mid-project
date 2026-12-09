import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { Badge } from "./Badge";

describe("the status badge", () => {
  it("has the word and a mark that screen readers skip", () => {
    const html = renderToStaticMarkup(<Badge tone="success">מאושר</Badge>);
    expect(html).toContain('<span aria-hidden="true">✓</span>מאושר');
  });

  it("is the large size by default, and the compact one only when asked", () => {
    expect(renderToStaticMarkup(<Badge>בתמלול</Badge>)).not.toMatch(/compact/);
    expect(renderToStaticMarkup(<Badge compact>מתוכנן</Badge>)).toMatch(/compact/);
  });

  // The size is 1.5 times the old one, from the existing size variable, and never wider than its row.
  it("sizes its text at 1.5 times --text-sm, with logical padding", () => {
    const css = readFileSync(new URL("./Badge.module.css", import.meta.url), "utf8");
    const base = css.slice(0, css.indexOf(".neutral"));
    expect(base).toContain("font-size: calc(var(--text-sm) * 1.5)");
    expect(base).toContain("padding-inline: calc(var(--s2) * 1.5)");
    expect(base).not.toMatch(/\b(left|right)\b/);
  });
});
