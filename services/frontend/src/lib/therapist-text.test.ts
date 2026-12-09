import { describe, expect, it } from "vitest";

import type { Note } from "./api/schemas";
import { availabilityErrorMessage, isNoteId, isPatientId, isSlotId, noteViews, therapistErrorMessage } from "./therapist-text";

const ZONE = "Asia/Jerusalem";
const ID = "20261207T080000000000Z-0123456789abcdef";
const note = (over: Partial<Note> = {}): Note => ({
  note_id: ID,
  patient_id: "patient-1",
  type: "written",
  status: "approved",
  text: "טקסט",
  homework: null,
  s3_key: null,
  published: false,
  created_at: "2026-12-07T08:00:00+00:00",
  updated_at: "2026-12-07T08:00:00+00:00",
  appointment_id: null,
  attempt: null,
  failed_stage: null,
  error_code: null,
  files_deleted_at: null,
  ...over,
});

describe("therapist error messages", () => {
  it.each([
    ["forbidden", "המטופל/ת לא נמצא/ה"],
    ["not-found", "הסיכום לא נמצא. הנתונים עודכנו."],
    ["conflict", "לא ניתן לשתף סיכום מסוג זה"],
    ["invalid-input", "יש למלא את תוכן הסיכום"],
    ["failed", "אירעה שגיאה. נסו שוב."],
    ["timeout", "אירעה שגיאה. נסו שוב."],
    ["unavailable", "אירעה שגיאה. נסו שוב."],
    ["bad-response", "אירעה שגיאה. נסו שוב."],
  ] as const)("%s", (kind, message) => {
    expect(therapistErrorMessage(kind)).toBe(message);
  });
});

describe("ids", () => {
  it("accepts a record id and refuses anything that could change the path", () => {
    expect(isPatientId("0b6f1c1e-4a53-4f0e-9d7c-2a1b3c4d5e6f")).toBe(true);
    expect(isNoteId(ID)).toBe(true);
    for (const bad of ["", "..", "a/b", "a%2Fb", "a?b=1", "x".repeat(65), undefined, 5]) {
      expect(isPatientId(bad)).toBe(false);
      expect(isNoteId(bad)).toBe(false);
    }
  });
});

describe("the note list model", () => {
  it("is newest first, dated by created_at in the app zone, with type and status words", () => {
    const views = noteViews(
      [note(), note({ note_id: "20261208T220000000000Z-0123456789abcdef", type: "pdf", status: "uploaded", text: null, created_at: "2026-12-08T22:30:00+00:00" })],
      "patient-1",
      ZONE,
    );
    expect(views.map((view) => view.title)).toEqual(["סיכום מתאריך 9 בדצמבר 2026, 00:30", "סיכום מתאריך 7 בדצמבר 2026, 10:00"]);
    expect(views.map((view) => view.kind)).toEqual(["PDF · הועלה", "כתוב · מאושר"]);
  });

  it("gives the date and the time apart, so the time can be shown left to right", () => {
    const [view] = noteViews([note()], "patient-1", ZONE);
    expect([view.day, view.time]).toEqual(["סיכום מתאריך 7 בדצמבר 2026", "10:00"]);
  });

  it("passes on no file key and no other patient's note", () => {
    const views = noteViews([note({ s3_key: "pdf/secret-key.pdf" }), note({ patient_id: "patient-2" })], "patient-1", ZONE);
    expect(views).toHaveLength(1);
    expect(JSON.stringify(views)).not.toContain("secret-key");
  });
});

describe("availability error messages", () => {
  const CONFLICT =
    "לא ניתן לבצע את הפעולה: ייתכן שהשעה חופפת לשעה אחרת, גם כזו שאינה מופיעה בטבלה, או שמצבה השתנה בינתיים. הנתונים עודכנו.";
  it.each([
    ["forbidden", "אין לך הרשאה לפעולה הזו."],
    ["not-found", "השעה לא נמצאה. הנתונים עודכנו."],
    ["conflict", CONFLICT],
    ["invalid-input", "לא ניתן לבצע את הפעולה על השעה הזו. ייתכן שהיא כבר עברה."],
    ["failed", "אירעה שגיאה. נסו שוב."],
    ["timeout", "אירעה שגיאה. נסו שוב."],
    ["unavailable", "אירעה שגיאה. נסו שוב."],
    ["bad-response", "אירעה שגיאה. נסו שוב."],
  ] as const)("%s", (kind, message) => {
    expect(availabilityErrorMessage(kind)).toBe(message);
  });

  it("accepts only the service's slot id format", () => {
    expect(isSlotId("2026-12-14T07:00:00Z")).toBe(true);
    for (const bad of ["", "../x", "2026-12-14T07:00:00+02:00", "2026-12-14T07:00:00Z/booking", " 2026-12-14T07:00:00Z", 5, null])
      expect(isSlotId(bad)).toBe(false);
  });
});
