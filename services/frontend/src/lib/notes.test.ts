import { describe, expect, it } from "vitest";

import type { PatientNote } from "./api/schemas";
import { isListed, patientSummaries } from "./notes";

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

describe("the list", () => {
  it("is newest first by created_at, whatever order the service used", () => {
    const list = summaries(
      note("b", "2026-12-03T08:00:00.000000+00:00"),
      note("c", "2026-12-07T08:00:00.000000+00:00"),
      note("a", "2026-11-30T08:00:00.000000+00:00"),
    );
    expect(list.map((s) => s.text)).toEqual(["text c", "text b", "text a"]);
  });

  it("titles each note with its Hebrew date", () => {
    const [summary] = summaries(note("a", "2026-12-07T08:00:00+00:00"));
    expect(summary.title).toBe("סיכום מתאריך 7 בדצמבר 2026");
  });

  it("takes the date in Asia/Jerusalem, not in UTC", () => {
    const [summary] = summaries(note("a", "2026-12-06T22:30:00+00:00"));
    expect(summary.title).toBe("סיכום מתאריך 7 בדצמבר 2026");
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

  it("passes on the note id only, never the patient's id", () => {
    const [summary] = summaries(note("20261207T080000000000Z-0123456789abcdef", at));
    expect(Object.keys(summary).sort()).toEqual(["homework", "noteId", "text", "title"]);
    expect(summary.noteId).toBe("20261207T080000000000Z-0123456789abcdef");
    expect(JSON.stringify(summary)).not.toContain(ME);
  });

  it("reads empty homework as none", () => {
    expect(summaries(note("a", at, { homework: "  \n " }))[0].homework).toBeNull();
  });

  it("isListed is the one rule for what the patient sees", () => {
    expect(isListed(note("a", at), ME)).toBe(true);
    expect(isListed(note("a", at), "patient-2")).toBe(false);
    expect(isListed(note("a", at, { type: "pdf" }), ME)).toBe(false);
    expect(isListed(note("a", at, { type: "audio", text: null }), ME)).toBe(false);
  });
});
