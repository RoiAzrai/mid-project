import { describe, expect, it } from "vitest";

import { fileSizeText } from "./file-size";

describe("the size of a chosen file", () => {
  it("is in bytes, KB or MB, with one decimal only for MB", () => {
    expect(fileSizeText(0)).toBe("0 B");
    expect(fileSizeText(900)).toBe("900 B");
    expect(fileSizeText(2048)).toBe("2 KB");
    expect(fileSizeText(1536)).toBe("2 KB");
    expect(fileSizeText(4.2 * 1024 * 1024)).toBe("4.2 MB");
    expect(fileSizeText(120 * 1024 * 1024)).toBe("120 MB");
  });
});
