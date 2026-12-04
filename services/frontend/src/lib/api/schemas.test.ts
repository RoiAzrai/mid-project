// Samples copied from the shapes of the services' pydantic response models
// (records-service patients.py, notes.py; appointments-service slots.py).
import { describe, expect, it } from "vitest";

import {
  Appointment,
  Consent,
  Note,
  NoteUpload,
  Patient,
  PatientNote,
  PatientSlot,
  Slot,
} from "./schemas";

const CONSENT = {
  patient: { granted: true, updated_at: "2026-12-01T08:00:00.000000+00:00" },
  therapist: { granted: false, updated_at: null },
};
const PATIENT = {
  patient_id: "1f0c7a52-4c1e-4a7b-9d5e-2b9f0a3c4d5e",
  display_name: "מטופלת בדויה",
  treatment_approaches: ["CBT"],
  focus_topics: ["שינה"],
  index_event: null,
  consent: CONSENT,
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
    expect(Consent.parse(CONSENT)).toEqual(CONSENT);
    expect(Note.parse(NOTE)).toEqual(NOTE);
    const patientNote = { note_id: NOTE.note_id, patient_id: NOTE.patient_id, type: "written", text: "t", homework: null, created_at: NOTE.created_at };
    expect(PatientNote.parse(patientNote)).toEqual(patientNote);
    const upload = { note: { ...NOTE, type: "pdf", status: "uploaded", text: null, s3_key: "pdf/p/n.pdf" }, upload: { url: "http://s3", fields: { key: "pdf/p/n.pdf" } } };
    expect(NoteUpload.parse(upload)).toEqual(upload);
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
