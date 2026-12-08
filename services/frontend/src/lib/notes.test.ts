import { afterEach, describe, expect, it, vi } from "vitest";

import type { PatientNote } from "./api/schemas";
import { patientSummaries, saveTextFile, summaryFile } from "./notes";

const TZ = "Asia/Jerusalem";
const ME = "patient-1";
const note = (id: string, created: string, over: Partial<PatientNote> = {}): PatientNote => ({
  note_id: id,
  patient_id: ME,
  type: "written",
  text: `text ${id}`,
  homework: null,
  created_at: created,
  ...over,
});
const summaries = (...notes: PatientNote[]) => patientSummaries(notes, ME, TZ);

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("the list", () => {
  it("is newest first by created_at, whatever order the service used", () => {
    const list = summaries(
      note("b", "2026-12-03T08:00:00.000000+00:00"),
      note("c", "2026-12-07T08:00:00.000000+00:00"),
      note("a", "2026-11-30T08:00:00.000000+00:00"),
    );
    expect(list.map((s) => s.text)).toEqual(["text c", "text b", "text a"]);
  });

  it("titles each note with its Hebrew date, and the file with the same date", () => {
    const [summary] = summaries(note("a", "2026-12-07T08:00:00+00:00"));
    expect(summary.title).toBe("סיכום מתאריך 7 בדצמבר 2026");
    expect(summary.fileName).toBe("therabrief-summary-2026-12-07.txt");
  });

  it("takes the date in Asia/Jerusalem, not in UTC", () => {
    const [summary] = summaries(note("a", "2026-12-06T22:30:00+00:00"));
    expect(summary.title).toBe("סיכום מתאריך 7 בדצמבר 2026");
    expect(summary.fileName).toBe("therabrief-summary-2026-12-07.txt");
  });

  it("counts notes of the same day, 1 for the earliest, and leaves other days without a counter", () => {
    const list = summaries(
      note("a", "2026-12-07T08:00:00+00:00"),
      note("b", "2026-12-07T09:00:00+00:00"),
      note("c", "2026-12-05T09:00:00+00:00"),
    );
    expect(list.map((s) => s.title)).toEqual([
      "סיכום מתאריך 7 בדצמבר 2026 (2)",
      "סיכום מתאריך 7 בדצמבר 2026 (1)",
      "סיכום מתאריך 5 בדצמבר 2026",
    ]);
    expect(list.map((s) => s.fileName)).toEqual([
      "therabrief-summary-2026-12-07-2.txt",
      "therabrief-summary-2026-12-07-1.txt",
      "therabrief-summary-2026-12-05.txt",
    ]);
  });
});

describe("defensive filtering", () => {
  const at = "2026-12-07T08:00:00+00:00";

  it("drops another patient's note", () => {
    expect(summaries(note("other", at, { patient_id: "patient-2" }))).toEqual([]);
  });

  it("drops a PDF", () => {
    expect(summaries(note("p", at, { type: "pdf" }))).toEqual([]);
  });

  // The service sends published notes only, and publishes a recording only once it is approved.
  it("lists a published recording summary with its homework", () => {
    const [summary] = summaries(note("a", at, { type: "audio", homework: "one\ntwo" }));
    expect([summary.text, summary.homework]).toEqual(["text a", "one\ntwo"]);
  });

  it("drops a recording with no summary", () => {
    expect(summaries(note("a", at, { type: "audio", text: null }))).toEqual([]);
  });

  it("does not count a dropped note in the same-day counter", () => {
    const [summary, ...rest] = summaries(note("mine", at), note("pdf", at, { type: "pdf" }));
    expect(rest).toEqual([]);
    expect(summary.title).toBe("סיכום מתאריך 7 בדצמבר 2026");
  });

  it("passes on no id of any kind", () => {
    const [summary] = summaries(note("20261207T080000000000Z-0123456789abcdef", at));
    expect(Object.keys(summary).sort()).toEqual(["fileName", "homework", "text", "title"]);
    expect(JSON.stringify({ ...summary, text: "" })).not.toContain("0123456789abcdef");
  });

  it("reads empty homework as none", () => {
    expect(summaries(note("a", at, { homework: "  \n " }))[0].homework).toBeNull();
  });
});

describe("the downloaded file", () => {
  const summary = {
    title: "סיכום מתאריך 7 בדצמבר 2026",
    fileName: "therabrief-summary-2026-12-07.txt",
    text: "שורה אחת\nשורה שתיים\r\nשורה שלוש\rסוף",
    homework: "משימה ראשונה\nמשימה שנייה",
  };

  it("starts with a UTF-8 BOM", async () => {
    const bytes = new Uint8Array(await new Blob([summaryFile(summary)]).arrayBuffer());
    expect([...bytes.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
  });

  const M = "\u200F"; // right-to-left mark
  const lines = (file: string) => file.replace(/^\uFEFF/, "").split("\r\n");

  it("holds the title, the text and the homework, with CRLF line endings only", () => {
    expect(summaryFile(summary)).toBe(
      `\uFEFF${M}סיכום מתאריך 7 בדצמבר 2026${M}\r\n\r\n` +
        `${M}שורה אחת${M}\r\n${M}שורה שתיים${M}\r\n${M}שורה שלוש${M}\r\n${M}סוף${M}\r\n\r\n` +
        `${M}משימות לבית:${M}\r\n${M}משימה ראשונה${M}\r\n${M}משימה שנייה${M}\r\n`,
    );
    expect(summaryFile(summary)).not.toMatch(/\r(?!\n)|(?<!\r)\n/);
  });

  // Named: the file reads right-to-left in a plain text editor (Windows Notepad).
  it("starts and ends every non-empty line with a right-to-left mark; empty lines stay empty", () => {
    const file = summaryFile({ ...summary, title: "סיכום מתאריך 7 בדצמבר 2026 (3)" });
    expect(file.startsWith(`\uFEFF${M}`)).toBe(true);
    for (const line of lines(file)) {
      if (line) expect(line.startsWith(M) && line.endsWith(M)).toBe(true);
      else expect(line).toBe("");
    }
    expect(lines(file)[0]).toBe(`${M}סיכום מתאריך 7 בדצמבר 2026 (3)${M}`);
  });

  it("changes the note text only by the added marks, mixed Hebrew, digits and Latin included", () => {
    const text = "שורה עם 3 משימות ו-CBT (שלב 2)\n\nsecond: English line";
    const file = summaryFile({ ...summary, text, homework: null });
    const body = lines(file).slice(2, -1).map((line) => line.replaceAll(M, ""));
    expect(body.join("\n")).toBe(text);
  });

  it("has no homework part when there is none", () => {
    const file = summaryFile({ ...summary, homework: null });
    expect(file).not.toContain("משימות לבית");
    expect(file.endsWith(`${M}סוף${M}\r\n`)).toBe(true);
  });

  it("is saved under its ASCII name, from a blob URL that is released", async () => {
    const link = { href: "", download: "", click: vi.fn() };
    vi.stubGlobal("document", { createElement: () => link });
    let blob: Blob | undefined;
    vi.spyOn(URL, "createObjectURL").mockImplementation((value) => {
      blob = value as Blob;
      return "blob:demo";
    });
    const revoke = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});

    saveTextFile(summary.fileName, summaryFile(summary));

    expect(link.download).toBe("therabrief-summary-2026-12-07.txt");
    expect(link.href).toBe("blob:demo"); // never the text itself in a URL
    expect(link.click).toHaveBeenCalledOnce();
    expect(revoke).toHaveBeenCalledWith("blob:demo");
    expect(blob?.type).toBe("text/plain;charset=utf-8");
    expect(await blob?.text()).toContain("שורה אחת");
  });

  // Named: clinical text is never written to a log.
  it("never passes note text to the console while listing, building or saving", () => {
    const spies = (["log", "info", "warn", "error", "debug", "trace", "dir", "table"] as const).map((method) =>
      vi.spyOn(console, method),
    );
    vi.stubGlobal("document", { createElement: () => ({ click: () => {} }) });
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:demo");
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});

    const [listed] = summaries(note("a", "2026-12-07T08:00:00+00:00", { text: "SECRET-TEXT" }));
    saveTextFile(listed.fileName, summaryFile(listed));

    for (const spy of spies) expect(spy).not.toHaveBeenCalled();
  });
});
