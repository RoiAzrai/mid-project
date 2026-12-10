import { describe, expect, it } from "vitest";

import { pageCuts } from "./summary-pdf";

describe("the page breaks of a summary", () => {
  it("keeps a summary that fits on one page whole", () => {
    expect(pageCuts([10, 20], 100, 200)).toEqual([[0, 100]]);
    expect(pageCuts([], 200, 200)).toEqual([[0, 200]]);
  });

  it("breaks only at the edges of a block: the top or bottom of a paragraph, item or heading", () => {
    const edges = [90, 180, 270];
    expect(pageCuts(edges, 400, 200)).toEqual([
      [0, 180],
      [180, 270],
      [270, 400],
    ]);
  });

  it("covers the whole summary, every page starting where the last one stopped", () => {
    const edges = [30, 75, 120, 200, 260, 330, 410, 480, 555];
    const slices = pageCuts(edges, 600, 220);
    expect(slices[0][0]).toBe(0);
    expect(slices.at(-1)![1]).toBe(600);
    for (let at = 1; at < slices.length; at++) expect(slices[at][0]).toBe(slices[at - 1][1]);
    for (const [start, end] of slices) expect(end - start).toBeLessThanOrEqual(220);
  });

  it("cuts inside a block only when that block is taller than a page", () => {
    // The block from 10 to 450 is taller than the 200 px page: it is cut at the page's end, and nowhere else.
    expect(pageCuts([10, 450], 500, 200)).toEqual([
      [0, 10],
      [10, 210],
      [210, 410],
      [410, 500],
    ]);
  });

  it("ignores edges outside the summary", () => {
    expect(pageCuts([-5, 0, 600], 300, 200)).toEqual(pageCuts([], 300, 200));
    expect(pageCuts([-5, 0, 600], 300, 200)).toEqual([
      [0, 200],
      [200, 300],
    ]);
  });
});
