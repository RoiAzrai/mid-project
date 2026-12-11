import { describe, expect, it } from "vitest";

import { summaryFileNames } from "./summary-file";

const TZ = "Asia/Jerusalem";

describe("the file name of a summary", () => {
  it("is the date alone, as a PDF, with no patient's name", () => {
    const names = summaryFileNames([{ id: "a", created_at: "2026-12-07T08:00:00+00:00" }], TZ);
    expect(names.get("a")).toBe("therabrief-summary-2026-12-07.pdf");
  });

  it("takes the date in Asia/Jerusalem, not in UTC", () => {
    const names = summaryFileNames([{ id: "a", created_at: "2026-12-06T22:30:00+00:00" }], TZ);
    expect(names.get("a")).toBe("therabrief-summary-2026-12-07.pdf");
  });

  it("numbers the summaries of one day: the earliest has no suffix, then -2, -3", () => {
    const names = summaryFileNames(
      [
        { id: "b", created_at: "2026-12-07T09:00:00+00:00" },
        { id: "a", created_at: "2026-12-07T08:00:00+00:00" },
        { id: "c", created_at: "2026-12-07T10:00:00+00:00" },
        { id: "d", created_at: "2026-12-05T09:00:00+00:00" },
      ],
      TZ,
    );
    expect([names.get("a"), names.get("b"), names.get("c"), names.get("d")]).toEqual([
      "therabrief-summary-2026-12-07.pdf",
      "therabrief-summary-2026-12-07-2.pdf",
      "therabrief-summary-2026-12-07-3.pdf",
      "therabrief-summary-2026-12-05.pdf",
    ]);
  });

  it("orders two summaries of the same instant by their id, as the list does", () => {
    const names = summaryFileNames(
      [
        { id: "20261207T080000000000Z-aaaaaaaaaaaaaaaa", created_at: "2026-12-07T08:00:00+00:00" },
        { id: "20261207T080000000000Z-bbbbbbbbbbbbbbbb", created_at: "2026-12-07T08:00:00+00:00" },
      ],
      TZ,
    );
    expect(names.get("20261207T080000000000Z-bbbbbbbbbbbbbbbb")).toBe("therabrief-summary-2026-12-07-2.pdf");
    expect(names.get("20261207T080000000000Z-aaaaaaaaaaaaaaaa")).toBe("therabrief-summary-2026-12-07.pdf");
  });
});
