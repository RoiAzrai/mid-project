import { describe, expect, it } from "vitest";

import type { Consents, Note, Slot } from "./api/schemas";
import { audioContentType, recordingErrorText, recordingMessage, sessionViews, statusBadge } from "./recordings";

const TZ = "Asia/Jerusalem";
const SLOT_ID = "2026-12-07T08:00:00Z";

const slot = (over: Partial<Slot> = {}): Slot => ({
  slot_id: SLOT_ID,
  start_time: SLOT_ID,
  end_time: "2026-12-07T08:50:00Z",
  status: "booked",
  published: true,
  patient_id: "patient-1",
  ...over,
});
const note = (over: Partial<Note> = {}): Note => ({
  note_id: "20261207T090000000000Z-0123456789abcdef",
  patient_id: "patient-1",
  type: "audio",
  status: "draft",
  text: "SUMMARY",
  homework: null,
  s3_key: "audio/SECRET-KEY.mp3",
  published: false,
  created_at: "2026-12-07T09:00:00+00:00",
  updated_at: "2026-12-07T09:00:00+00:00",
  appointment_id: SLOT_ID,
  attempt: 1,
  failed_stage: null,
  error_code: null,
  files_deleted_at: null,
  edited_at: null,
  from_brief: false,
  ...over,
});
const views = (slots: Slot[], notes: Note[], consents: Consents = {}) =>
  sessionViews({ slots, notes, consents, patientId: "patient-1", timeZone: TZ });

describe("a written note linked to a meeting", () => {
  it("test_a_linked_written_note_is_not_a_recording_row", () => {
    const linked = note({ type: "written", status: "approved", appointment_id: SLOT_ID, note_id: "20261207T100000000000Z-0123456789abcdef" });
    const [row, ...rest] = views([slot()], [linked]);
    expect(rest).toEqual([]);
    expect(row.appointmentId).toBe(SLOT_ID);
    expect(row.key).toBe(SLOT_ID);
    expect(JSON.stringify(row)).not.toContain(linked.note_id);
  });
});

describe("the content type of a recording", () => {
  it.each([
    ["a.mp3", "audio/mpeg"],
    ["a.m4a", "audio/mp4"],
    ["a.wav", "audio/wav"],
    ["a.webm", "audio/webm"],
    ["a.ogg", "audio/ogg"],
    ["a.amr", "audio/amr"],
    ["הקלטה 12.7.M4A", "audio/mp4"],
  ])("comes from the extension: %s", (name, type) => {
    expect(audioContentType(name)).toBe(type);
  });

  it.each(["a.txt", "a.mp4", "mp3", "a.mp3.exe", "", "a.constructor"])("is refused for %s", (name) => {
    expect(audioContentType(name)).toBeNull();
  });
});

describe("status words", () => {
  it.each([
    ["uploaded", "ההעלאה לא הושלמה", "warning"],
    ["transcribing", "בתמלול", "neutral"],
    ["summarizing", "בסיכום", "neutral"],
    ["draft", "מוכן לעיון", "pending"],
    ["approved", "מאושר", "success"],
    ["failed", "העיבוד נכשל", "danger"],
    ["withdrawn", "בוטל", "warning"],
  ] as const)("%s", (status, text, tone) => {
    expect(statusBadge(status)).toEqual({ text, tone });
  });

  it.each(["transcribe_failed", "transcribe_timeout", "no_speech", "summary_failed", "summary_invalid"] as const)(
    "has a fixed Hebrew message for %s",
    (code) => {
      expect(recordingErrorText(code)).toMatch(/[א-ת]/);
      expect(recordingErrorText(code)).not.toContain(code);
    },
  );

  it("has a general message for a failure with no code", () => {
    expect(recordingErrorText(null)).toMatch(/[א-ת]/);
  });
});

describe("error messages", () => {
  it.each(["upload", "finish", "approve", "transcript", "audio"] as const)("a 409 on %s says something of its own", (step) => {
    expect(recordingMessage(step, "conflict")).not.toBe(recordingMessage(step, "failed"));
  });

  it("says the patient is missing for a 403, and is general for a service failure", () => {
    expect(recordingMessage("upload", "forbidden")).toBe("המטופל/ת לא נמצא/ה");
    expect(recordingMessage("upload", "not-found")).toBe("ההקלטה לא נמצאה. הנתונים עודכנו.");
    expect(recordingMessage("upload", "timeout")).toBe("אירעה שגיאה. נסו שוב.");
  });
});

describe("sessions and their recordings", () => {
  it("lists this patient's booked appointments, newest first, with an upload for each booked one", () => {
    const later = "2026-12-08T09:00:00Z";
    const list = views(
      [
        slot(),
        slot({ slot_id: later, start_time: later }),
        slot({ slot_id: "2026-12-08T13:00:00Z", start_time: "2026-12-08T13:00:00Z" }), // later: still takes an upload
        slot({ slot_id: "2026-12-06T08:00:00Z", start_time: "2026-12-06T08:00:00Z", status: "cancelled" }),
        slot({ slot_id: "2026-12-05T08:00:00Z", start_time: "2026-12-05T08:00:00Z", status: "free", patient_id: null }),
        slot({ slot_id: "2026-12-04T08:00:00Z", start_time: "2026-12-04T08:00:00Z", patient_id: "patient-2" }),
      ],
      [],
    );
    expect(list.map((s) => [s.appointmentId, s.recording, s.canUpload])).toEqual([
      ["2026-12-08T13:00:00Z", null, true],
      [later, null, true],
      [SLOT_ID, null, true],
    ]);
    expect([list[2].day, list[2].time]).toEqual(["פגישה מתאריך 7 בדצמבר 2026", "10:00"]);
  });

  it("gives each appointment its own consent, none when there is no entry", () => {
    const later = "2026-12-08T09:00:00Z";
    const mine = { patient: true, therapist: false, locked: false };
    const list = views([slot(), slot({ slot_id: later, start_time: later })], [], { [SLOT_ID]: mine });
    expect(list.map((s) => s.consent)).toEqual([{ patient: false, therapist: false, locked: false }, mine]);
  });

  it("passes on no file key, and ignores notes that are not this patient's recordings", () => {
    const list = views([slot()], [note({ patient_id: "patient-2" }), note({ type: "pdf" }), note()]);
    expect(list).toHaveLength(1);
    expect(JSON.stringify(list)).not.toContain("SECRET-KEY");
  });

  it.each([
    // status, failed stage, audio, transcript, upload again
    ["uploaded", null, false, false, true],
    ["transcribing", null, true, false, false],
    ["summarizing", null, true, true, false],
    ["draft", null, true, true, false],
    ["approved", null, true, true, false],
    ["failed", "transcription", true, false, true],
    ["failed", "summary", true, true, true],
    ["withdrawn", null, false, false, true],
  ] as const)("%s (%s) offers audio %s, transcript %s, upload %s", (status, stage, audio, transcript, upload) => {
    const [session] = views([slot()], [note({ status, failed_stage: stage })]);
    expect([session.recording!.hasAudio, session.recording!.hasTranscript, session.canUpload]).toEqual([audio, transcript, upload]);
  });

  it("offers neither file once they are deleted", () => {
    const [session] = views([slot()], [note({ status: "approved", files_deleted_at: "2026-12-08T10:00:00+00:00" })]);
    expect(session.recording).toMatchObject({ hasAudio: false, hasTranscript: false, filesDeleted: true, text: "SUMMARY" });
  });

  it("shows the recording that blocks the appointment over a newer failed one", () => {
    const newer = note({ note_id: "20261207T100000000000Z-0123456789abcdef", created_at: "2026-12-07T10:00:00+00:00", status: "uploaded" });
    expect(views([slot()], [note(), newer])[0].recording!.status).toBe("draft");
  });

  it("otherwise shows the newest attempt", () => {
    const newer = note({ note_id: "20261207T100000000000Z-0123456789abcdef", created_at: "2026-12-07T10:00:00+00:00", status: "uploaded" });
    expect(views([slot()], [note({ status: "failed" }), newer])[0].recording!.status).toBe("uploaded");
  });

  it("keeps a recording whose appointment is not in the list, with no upload", () => {
    const [session] = views([], [note({ status: "failed" })]);
    expect([session.recording!.status, session.canUpload]).toEqual(["failed", false]);
    expect(session.day).toBe("פגישה מתאריך 7 בדצמבר 2026");
  });

  it("keeps a recording with no appointment id", () => {
    const [session] = views([], [note({ appointment_id: null })]);
    expect([session.appointmentId, session.recording!.status]).toEqual([null, "draft"]);
  });
});
