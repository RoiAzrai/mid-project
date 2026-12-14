// Samples copied from the shapes of the services' pydantic response models
// (records-service patients.py, notes.py; appointments-service slots.py).
import { describe, expect, it } from "vitest";

import {
  Appointment,
  AppointmentConsent,
  AudioUrl,
  Consents,
  Note,
  NoteUpload,
  Patient,
  PatientNote,
  PatientSlot,
  Slot,
  Transcript,
} from "./schemas";

const CONSENT = { patient: true, therapist: false, locked: false };
const PATIENT = {
  patient_id: "1f0c7a52-4c1e-4a7b-9d5e-2b9f0a3c4d5e",
  display_name: "מטופלת בדויה",
  treatment_approaches: ["CBT"],
  focus_topics: ["שינה"],
  index_event: null,
};
const NOTE = {
  note_id: "20261201T080000123456Z-0123456789abcdef",
  patient_id: PATIENT.patient_id,
  type: "written",
  status: "approved",
  text: "טקסט בדוי",
  homework: null,
  s3_key: null,
  published: false,
  created_at: "2026-12-01T08:00:00.123456+00:00",
  updated_at: "2026-12-01T08:00:00.123456+00:00",
  appointment_id: null,
  attempt: null,
  failed_stage: null,
  error_code: null,
  files_deleted_at: null,
  edited_at: null,
  from_brief: false,
};
const SLOT = {
  slot_id: "2026-12-10T07:00:00Z",
  start_time: "2026-12-10T07:00:00Z",
  end_time: "2026-12-10T07:50:00Z",
  status: "booked",
  published: true,
  patient_id: PATIENT.patient_id,
};

describe("response schemas", () => {
  it("parse the records-service shapes", () => {
    expect(Patient.parse(PATIENT)).toEqual(PATIENT);
    expect(AppointmentConsent.parse(CONSENT)).toEqual(CONSENT);
    const consents = { "2026-12-10T07:00:00Z": CONSENT };
    expect(Consents.parse(consents)).toEqual(consents);
    expect(Note.parse(NOTE)).toEqual(NOTE);
    const patientNote = { note_id: NOTE.note_id, patient_id: NOTE.patient_id, type: "written", text: "t", homework: null, created_at: NOTE.created_at };
    expect(PatientNote.parse(patientNote)).toEqual(patientNote);
    const upload = { note: { ...NOTE, type: "pdf", status: "uploaded", text: null, s3_key: "pdf/p/n.pdf" }, upload: { url: "http://s3", fields: { key: "pdf/p/n.pdf" } } };
    expect(NoteUpload.parse(upload)).toEqual(upload);
  });

  // Named: no status of a recording makes the notes screen refuse the whole list.
  it.each(["uploaded", "transcribing", "summarizing", "draft", "approved", "failed", "withdrawn"])("parse a recording that is %s", (status) => {
    const recording = { ...NOTE, type: "audio", status, appointment_id: "2026-12-01T07:00:00Z", attempt: 1, failed_stage: "summary", error_code: "summary_invalid" };
    expect(Note.parse(recording)).toEqual(recording);
  });

  it("parse a transcript and a playback URL", () => {
    const transcript = { note_id: NOTE.note_id, segments: [{ speaker: 2, start_seconds: 1.5, text: "t" }] };
    expect(Transcript.parse(transcript)).toEqual(transcript);
    const audio = { url: "https://s3", expires_in_seconds: 300 };
    expect(AudioUrl.parse(audio)).toEqual(audio);
  });

  it("parse the appointments-service shapes", () => {
    expect(Slot.parse(SLOT)).toEqual(SLOT);
    expect(Slot.parse({ ...SLOT, status: "free", patient_id: null })).toMatchObject({ patient_id: null });
    const { slot_id, start_time, end_time } = SLOT;
    expect(PatientSlot.parse({ slot_id, start_time, end_time })).toEqual({ slot_id, start_time, end_time });
    expect(Appointment.parse({ slot_id, start_time, end_time, status: "cancelled" })).toMatchObject({ status: "cancelled" });
  });

  it("refuse an unknown status or a missing field", () => {
    expect(Slot.safeParse({ ...SLOT, status: "maybe" }).success).toBe(false);
    expect(Note.safeParse({ ...NOTE, type: "video" }).success).toBe(false);
    const { display_name: _, ...nameless } = PATIENT;
    expect(Patient.safeParse(nameless).success).toBe(false);
  });

  it("drop fields the screens do not use", () => {
    expect(PatientSlot.parse({ ...SLOT })).toEqual({
      slot_id: SLOT.slot_id,
      start_time: SLOT.start_time,
      end_time: SLOT.end_time,
    });
  });
});

describe("AssistantReply after decision 49", () => {
  const base = { reply: "טקסט", patient_id: null, brief: null, handbook_sources: [] };

  it("has no proposal: a field an older ai-service sends is dropped", async () => {
    const { AssistantReply } = await import("./schemas");
    const proposal = { proposal_id: "0b6c1d4e-8f3a-4c2b-9d7e-1a2b3c4d5e6f", card_text: "כרטיס", action: "save_summary" };
    expect(AssistantReply.parse({ ...base, proposal })).not.toHaveProperty("proposal");
  });

  it("keeps the patient id and slot id of each meeting without a summary", async () => {
    const { AssistantReply } = await import("./schemas");
    const item = { patient_name: "דנה", when: "יום שני, 07.12, 09:00", patient_id: "P1", slot_id: "2026-12-07T07:00:00Z" };
    expect(AssistantReply.parse({ ...base, missing_summaries: [item] }).missing_summaries).toEqual([item]);
    expect(AssistantReply.safeParse({ ...base, missing_summaries: [{ patient_name: "דנה", when: "x" }] }).success).toBe(false);
  });
});

