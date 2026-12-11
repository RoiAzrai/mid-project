import { describe, expect, it } from "vitest";

import {
  contentTypeFor,
  formatSize,
  isSourceId,
  newSourceProblem,
  SOURCE_ACCEPT,
  SOURCE_MAX_BYTES,
  SOURCE_MESSAGES,
  SOURCE_PDF_MAX_BYTES,
  serverRefusal,
  sourceErrorText,
  sourceMaxBytes,
  sourceRow,
  sourceTooLarge,
  uploadedAtText,
  uploadedByText,
} from "./medical-sources";

const GOOD = { name: "clinic-principles.md", title: "עקרונות הטיפול", version: "1.0", size: 2048 };

describe("the file", () => {
  it("accepts .md, .txt and .pdf, and gives each its content type", () => {
    expect(contentTypeFor("a.md")).toBe("text/markdown");
    expect(contentTypeFor("A.MD")).toBe("text/markdown");
    expect(contentTypeFor("notes.txt")).toBe("text/plain");
    expect(contentTypeFor("guide.pdf")).toBe("application/pdf");
    expect(contentTypeFor("scan.docx")).toBeNull();
  });

  it("offers .md, .txt and .pdf in the file picker", () => {
    expect(SOURCE_ACCEPT).toBe(".md,.txt,.pdf");
  });

  // Named: a file that is not .md, .txt or .pdf is refused before anything is sent.
  it("refuses a file that is not .md, .txt or .pdf", () => {
    expect(newSourceProblem({ ...GOOD, name: "scan.docx" })).toBe(SOURCE_MESSAGES.badType);
  });

  it("accepts a .pdf of 5 MB and refuses one a byte over, with the PDF limit in the message", () => {
    const pdf = { ...GOOD, name: "guide.pdf" };
    expect(newSourceProblem({ ...pdf, size: SOURCE_PDF_MAX_BYTES })).toBeNull();
    expect(newSourceProblem({ ...pdf, size: SOURCE_PDF_MAX_BYTES + 1 })).toBe(SOURCE_MESSAGES.tooLargePdf);
    expect(SOURCE_MESSAGES.tooLargePdf).toBe("הקובץ גדול מדי. המקסימום 5 MB.");
  });

  it("keeps the 200 KB limit for .md and .txt, whatever the PDF limit is", () => {
    expect(sourceMaxBytes("a.md")).toBe(SOURCE_MAX_BYTES);
    expect(sourceMaxBytes("a.txt")).toBe(SOURCE_MAX_BYTES);
    expect(sourceMaxBytes("a.pdf")).toBe(SOURCE_PDF_MAX_BYTES);
    expect(newSourceProblem({ ...GOOD, size: SOURCE_MAX_BYTES + 1 })).toBe(SOURCE_MESSAGES.tooLarge);
    expect(sourceTooLarge("a.pdf")).toBe(SOURCE_MESSAGES.tooLargePdf);
    expect(sourceTooLarge("a.md")).toBe(SOURCE_MESSAGES.tooLarge);
  });

  it("refuses no file at all", () => {
    expect(newSourceProblem({ ...GOOD, name: "" })).toBe(SOURCE_MESSAGES.noFile);
  });

  it("refuses an empty file, and one over the 200 KB limit, and keeps the exact limit", () => {
    expect(newSourceProblem({ ...GOOD, size: 0 })).toBe(SOURCE_MESSAGES.emptyFile);
    expect(newSourceProblem({ ...GOOD, size: SOURCE_MAX_BYTES + 1 })).toBe(SOURCE_MESSAGES.tooLarge);
    expect(newSourceProblem({ ...GOOD, size: SOURCE_MAX_BYTES })).toBeNull();
  });

  it("refuses a name with a slash or a backslash, and a name over 96 characters", () => {
    expect(newSourceProblem({ ...GOOD, name: "x/a.md" })).toBe(SOURCE_MESSAGES.badName);
    expect(newSourceProblem({ ...GOOD, name: "x\\a.md" })).toBe(SOURCE_MESSAGES.badName);
    expect(newSourceProblem({ ...GOOD, name: `${"a".repeat(93)}.md` })).toBeNull(); // 96 characters
    expect(newSourceProblem({ ...GOOD, name: `${"a".repeat(94)}.md` })).toBe(SOURCE_MESSAGES.badName); // 97
  });
});

describe("the title and version", () => {
  it("needs a title, and a title of 200 characters at most", () => {
    expect(newSourceProblem({ ...GOOD, title: "   " })).toBe(SOURCE_MESSAGES.noTitle);
    expect(newSourceProblem({ ...GOOD, title: "א".repeat(201) })).toBe(SOURCE_MESSAGES.longTitle);
    expect(newSourceProblem({ ...GOOD, title: "א".repeat(200) })).toBeNull();
  });

  it("needs a version of 20 characters at most", () => {
    expect(newSourceProblem({ ...GOOD, version: "" })).toBe(SOURCE_MESSAGES.badVersion);
    expect(newSourceProblem({ ...GOOD, version: "1".repeat(21) })).toBe(SOURCE_MESSAGES.badVersion);
    expect(newSourceProblem({ ...GOOD, version: "1.0" })).toBeNull();
  });
});

describe("a source id from the page", () => {
  it("accepts the plain ids and the hashed ones, and nothing with a slash or a dot-dot", () => {
    expect(isSourceId("clinic-principles.md")).toBe(true);
    expect(isSourceId("file-0123456789abcdef.md")).toBe(true);
    expect(isSourceId("../secret")).toBe(false);
    expect(isSourceId("a/b.md")).toBe(false);
    expect(isSourceId("")).toBe(false);
    expect(isSourceId(undefined)).toBe(false);
  });
});

describe("the message for a failed call", () => {
  // Named: a conflict means a different thing on each step, and each says what to do.
  it("says what to do on a name that is taken, an unfinished upload, and the last file", () => {
    expect(sourceErrorText("create", "conflict")).toBe(SOURCE_MESSAGES.nameTaken);
    expect(sourceErrorText("finish", "conflict")).toBe(SOURCE_MESSAGES.uploadNotDone);
    expect(sourceErrorText("delete", "conflict")).toBe(SOURCE_MESSAGES.lastFile);
  });

  it("shows the index message on a 502 (it arrives as failed) for finish and delete", () => {
    expect(sourceErrorText("finish", "failed")).toBe(SOURCE_MESSAGES.indexUnavailable);
    expect(sourceErrorText("delete", "timeout")).toBe(SOURCE_MESSAGES.indexUnavailable);
  });

  it("shows the generic message for a failed create or download, and a missing file for a 404", () => {
    expect(sourceErrorText("create", "failed")).toBe("השירות נכשל בטיפול בבקשה. נסו שוב.");
    expect(sourceErrorText("download", "failed")).toBe("השירות נכשל בטיפול בבקשה. נסו שוב.");
    expect(sourceErrorText("download", "not-found")).toBe(SOURCE_MESSAGES.gone);
  });

  it("shows the forbidden text on a 403", () => {
    expect(sourceErrorText("delete", "forbidden")).toBe("אין לך הרשאה לפעולה הזו.");
  });

  it("shows the service's own 422 message only when it is one of the known messages", () => {
    // Named: a file without a section gets the plain message, and the service's text is not shown.
    const noSection = "המסמך חייב להכיל לפחות סעיף אחד. כל סעיף מתחיל בשורה שמתחילה ב-\"## \" ואחריה שם הסעיף.";
    expect(sourceErrorText("finish", "invalid-input", noSection)).toBe(SOURCE_MESSAGES.noSection);
    expect(SOURCE_MESSAGES.noSection).toContain("## ");
    expect(SOURCE_MESSAGES.noSection).not.toBe(noSection);
    expect(sourceErrorText("finish", "invalid-input", "a raw body with a patient")).toBe(SOURCE_MESSAGES.refused);
    expect(sourceErrorText("finish", "invalid-input", undefined)).toBe(SOURCE_MESSAGES.refused);
  });

  it("keeps the rule messages of records and ai-service apart from anything else", () => {
    expect(serverRefusal("יש כבר מספר המסמכים המרבי. מחקו מסמך לפני שמעלים מסמך חדש.")).toContain("מספר המסמכים");
    expect(serverRefusal("הקובץ אינו טקסט בקידוד UTF-8.")).toContain("UTF-8");
    expect(serverRefusal("something else")).toBe(SOURCE_MESSAGES.refused);
  });

  it("shows the PDF refusals: not a PDF, scanned, too many pages, and too large with its own limit", () => {
    expect(serverRefusal("הקובץ אינו PDF תקין.")).toBe("הקובץ אינו PDF תקין.");
    expect(serverRefusal("לא ניתן לקרוא טקסט מהקובץ. ייתכן שהוא סריקה (תמונה). יש להעלות PDF עם טקסט שאפשר לסמן.")).toContain("סריקה");
    expect(serverRefusal("המסמך ארוך מדי: מותר עד 30 עמודים.")).toBe("המסמך ארוך מדי: מותר עד 30 עמודים.");
    expect(serverRefusal("הקובץ גדול מדי. המקסימום 5 MB.")).toBe("הקובץ גדול מדי. המקסימום 5 MB.");
    expect(serverRefusal("המסמך ארוך מדי: מותר עד 3 עמודים.")).toBe("המסמך ארוך מדי: מותר עד 3 עמודים.");
    expect(serverRefusal("המסמך ארוך מדי: מותר עד 30 עמודים. <script>")).toBe(SOURCE_MESSAGES.refused);
  });
});

describe("the table text", () => {
  it("shows the size in KB, at least 1", () => {
    expect(formatSize(1)).toBe("1 KB");
    expect(formatSize(2048)).toBe("2 KB");
    expect(formatSize(204_800)).toBe("200 KB");
  });

  it("names the therapist, the first load and someone else", () => {
    expect(uploadedByText("dev-t1", "dev-t1")).toBe("את/ה");
    expect(uploadedByText("seed", "dev-t1")).toBe("טעינה ראשונית");
    expect(uploadedByText("dev-t2", "dev-t1")).toBe("מטפל/ת אחר/ת");
  });

  it("writes the upload time in the clinic's time zone", () => {
    // 22:30 UTC in December is 00:30 the next day in Israel.
    expect(uploadedAtText("2026-12-08T22:30:00Z", "Asia/Jerusalem")).toContain("9.12.2026");
  });

  it("prepares a row without the id of the uploader", () => {
    const row = sourceRow(
      { id: "a.md", name: "a.md", title: "A", version: "1.0", size: 1024, uploaded_at: "2026-12-08T10:00:00Z", uploaded_by: "dev-t1" },
      "dev-t1",
      "Asia/Jerusalem",
    );
    expect(row).toMatchObject({ id: "a.md", sizeText: "1 KB", byText: "את/ה" });
    expect(Object.values(row).join(" ")).not.toContain("dev-t1");
  });
});
