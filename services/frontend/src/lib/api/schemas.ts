// Copies of the services' response models (records-service patients.py and notes.py,
// appointments-service slots.py). A response that does not match is refused by the API client.
import { z } from "zod";

export const ConsentSide = z.object({ granted: z.boolean(), updated_at: z.string().nullable() });
export const Consent = z.object({ patient: ConsentSide, therapist: ConsentSide });

export const Patient = z.object({
  patient_id: z.string(),
  display_name: z.string(),
  treatment_approaches: z.array(z.string()),
  focus_topics: z.array(z.string()),
  index_event: z.string().nullable(),
  consent: Consent,
});

const NoteType = z.enum(["written", "pdf", "audio"]);

export const Note = z.object({
  note_id: z.string(),
  patient_id: z.string(),
  type: NoteType,
  status: z.enum(["uploaded", "transcribing", "draft", "approved"]),
  text: z.string().nullable(),
  homework: z.string().nullable(),
  s3_key: z.string().nullable(),
  published: z.boolean(),
  created_at: z.string(),
  updated_at: z.string(),
});

/** What a patient sees of a note: no file key and no workflow fields. */
export const PatientNote = z.object({
  note_id: z.string(),
  patient_id: z.string(),
  type: NoteType,
  text: z.string().nullable(),
  homework: z.string().nullable(),
  created_at: z.string(),
});

export const NoteUpload = z.object({
  note: Note,
  upload: z.object({ url: z.string(), fields: z.record(z.string(), z.string()) }),
});

/** What a patient sees of a slot: times only. */
export const PatientSlot = z.object({ slot_id: z.string(), start_time: z.string(), end_time: z.string() });

const SlotStatus = z.enum(["free", "booked", "cancelled"]);

/** A patient's own appointment. */
export const Appointment = PatientSlot.extend({ status: SlotStatus });

/** What the therapist sees. */
export const Slot = Appointment.extend({ published: z.boolean(), patient_id: z.string().nullable() });

export type Patient = z.infer<typeof Patient>;
export type Consent = z.infer<typeof Consent>;
export type Note = z.infer<typeof Note>;
export type PatientNote = z.infer<typeof PatientNote>;
export type NoteUpload = z.infer<typeof NoteUpload>;
export type PatientSlot = z.infer<typeof PatientSlot>;
export type Appointment = z.infer<typeof Appointment>;
export type Slot = z.infer<typeof Slot>;
