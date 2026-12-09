// Copies of the services' response models (records-service patients.py, notes.py and recordings.py,
// appointments-service slots.py). A response that does not match is refused by the API client.
import { z } from "zod";

/** One appointment's recording consent. `locked`: the upload is confirmed, so it cannot be withdrawn. */
export const AppointmentConsent = z.object({ patient: z.boolean(), therapist: z.boolean(), locked: z.boolean() });
/** Keyed by slot id. An appointment that is not here has no consent from either side. */
export const Consents = z.record(z.string(), AppointmentConsent);

export const Patient = z.object({
  patient_id: z.string(),
  display_name: z.string(),
  treatment_approaches: z.array(z.string()),
  focus_topics: z.array(z.string()),
  index_event: z.string().nullable(),
});

const NoteType = z.enum(["written", "pdf", "audio"]);

const NoteStatus = z.enum(["uploaded", "transcribing", "summarizing", "draft", "approved", "failed", "withdrawn"]);
const ErrorCode = z.enum(["transcribe_failed", "transcribe_timeout", "no_speech", "summary_failed", "summary_invalid"]);

export const Note = z.object({
  note_id: z.string(),
  patient_id: z.string(),
  type: NoteType,
  status: NoteStatus,
  text: z.string().nullable(),
  homework: z.string().nullable(),
  s3_key: z.string().nullable(),
  published: z.boolean(),
  created_at: z.string(),
  updated_at: z.string(),
  // Recordings only; null on written and PDF notes.
  appointment_id: z.string().nullable(),
  attempt: z.number().nullable(),
  failed_stage: z.enum(["transcription", "summary"]).nullable(),
  error_code: ErrorCode.nullable(),
  files_deleted_at: z.string().nullable(),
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

export const Transcript = z.object({
  note_id: z.string(),
  segments: z.array(z.object({ speaker: z.union([z.literal(1), z.literal(2)]), start_seconds: z.number(), text: z.string() })),
});

/** A short-lived S3 link to one recording. */
export const AudioUrl = z.object({ url: z.string(), expires_in_seconds: z.number() });

/** What a patient sees of a slot: times only. */
export const PatientSlot = z.object({ slot_id: z.string(), start_time: z.string(), end_time: z.string() });

const SlotStatus = z.enum(["free", "booked", "cancelled"]);

/** A patient's own appointment. */
export const Appointment = PatientSlot.extend({ status: SlotStatus });

/** What the therapist sees. */
export const Slot = Appointment.extend({ published: z.boolean(), patient_id: z.string().nullable() });

export type Patient = z.infer<typeof Patient>;
export type AppointmentConsent = z.infer<typeof AppointmentConsent>;
export type Consents = z.infer<typeof Consents>;
export type Note = z.infer<typeof Note>;
export type PatientNote = z.infer<typeof PatientNote>;
export type NoteUpload = z.infer<typeof NoteUpload>;
export type Transcript = z.infer<typeof Transcript>;
export type PatientSlot = z.infer<typeof PatientSlot>;
export type Appointment = z.infer<typeof Appointment>;
export type Slot = z.infer<typeof Slot>;
