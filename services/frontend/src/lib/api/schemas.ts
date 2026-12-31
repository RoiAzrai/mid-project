// Copies of the services' response models (records-service patients.py, notes.py and recordings.py,
// appointments-service slots.py). A response that does not match is refused by the API client.
import { z } from "zod";

import { isNoteId, isPatientId } from "../therapist-text";

/** One appointment's recording consent. `locked`: the upload is confirmed, so it cannot be withdrawn. */
export const AppointmentConsent = z.object({ patient: z.boolean(), therapist: z.boolean(), locked: z.boolean() });
/** Keyed by slot id. An appointment that is not here has no consent from either side. */
export const Consents = z.record(z.string(), AppointmentConsent);

export const Patient = z.object({
  patient_id: z.string(),
  display_name: z.string(),
  // Optional and nullable: a patient stored before the field existed has none.
  gender: z.enum(["female", "male"]).nullish(),
  treatment_approaches: z.array(z.string()),
  focus_topics: z.array(z.string()),
  index_event: z.string().nullable(),
});

/** A patient's login in Cognito (records-service patient_logins.py). pending: the temporary password is still in use. */
export const PatientLogin = z.object({ status: z.enum(["none", "pending", "active"]), username: z.string().nullable() });

/** Returned once, by creating or resetting a login. Never stored or logged. */
export const NewLogin = z.object({ username: z.string().min(1), temporary_password: z.string().min(1) });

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
  // The meeting: recordings, and written notes created since decision 49. Null on PDFs and legacy written notes.
  appointment_id: z.string().nullable(),
  attempt: z.number().nullable(),
  failed_stage: z.enum(["transcription", "summary"]).nullable(),
  error_code: ErrorCode.nullable(),
  files_deleted_at: z.string().nullable(),
  // Written notes only: when the therapist last changed the text.
  edited_at: z.string().nullable(),
  // Saved from a brief: ai-service never uses it as a source.
  from_brief: z.boolean().default(false),
});

/** DELETE {p}/notes/{id}: the note is gone. */
export const DeletedNote = z.object({ note_id: z.string(), deleted: z.literal(true) });

/** DELETE {p}/brief: the saved brief is gone. */
export const DeletedBrief = z.object({ patient_id: z.string(), deleted: z.literal(true) });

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

/** A handbook file of the clinic (records-service clinic.py, FileOut). Only listed once it is in the index. */
export const MedicalSource = z.object({
  id: z.string(),
  name: z.string(),
  title: z.string(),
  version: z.string(),
  size: z.number(),
  uploaded_at: z.string(),
  uploaded_by: z.string(),
});

/** The form for one new file: the browser sends the file straight to S3 with it. */
export const MedicalSourceUpload = z.object({
  id: z.string(),
  name: z.string(),
  upload: z.object({ url: z.string(), fields: z.record(z.string(), z.string()) }),
});

export const MedicalSourceDownload = z.object({ url: z.string(), expires_in_seconds: z.number() });

export const Transcript = z.object({
  note_id: z.string(),
  segments: z.array(z.object({ speaker: z.union([z.literal(1), z.literal(2)]), start_seconds: z.number(), text: z.string() })),
});

/** A short-lived S3 link to one recording. */
export const AudioUrl = z.object({ url: z.string(), expires_in_seconds: z.number() });

const briefText = z.string().min(1);

const HandbookSource = z.object({ doc_id: z.string(), title: z.string(), section: z.string(), version: z.string() });

/** The pre-session brief (build-plan "M5 and M6 contracts"). A sentence with no source is refused. */
export const Brief = z.object({
  status: z.enum(["ok", "not_enough_information"]),
  generated_at: z.iso.datetime(),
  prompt_version: z.string(),
  record_sentences: z.array(
    z.object({
      text: briefText,
      // The id becomes a link on the page, so its format is checked.
      sources: z.array(z.object({ note_id: z.string().refine(isNoteId), note_date: z.iso.date() })).min(1),
    }),
  ),
  suggestions: z.array(
    z.object({
      text: briefText,
      sources: z.array(HandbookSource).min(1),
    }),
  ),
});

/** ai-service's reply to a message (schemas.py AssistantReply). */
export const AssistantReply = z.object({
  reply: z.string().min(1),
  // The id becomes a link on the page, so its format is checked.
  patient_id: z.string().refine(isPatientId).nullable(),
  brief: Brief.nullable(),
  handbook_sources: z.array(HandbookSource),
  // The patients the reply is about. Missing from an older ai-service.
  patients: z.array(z.object({ patient_id: z.string().refine(isPatientId), display_name: z.string().min(1) })).default([]),
  // Past meetings without a summary, built by ai-service from a tool result: a "write a summary" link each.
  // The ids are checked one by one in the server action (isPatientId, isSlotId): a bad one drops only its item.
  missing_summaries: z
    .array(z.object({ patient_name: z.string().min(1), when: z.string().min(1), patient_id: z.string(), slot_id: z.string() }))
    .max(10)
    .default([]),
});

/** What a patient sees of a slot: times only. */
export const PatientSlot = z.object({ slot_id: z.string(), start_time: z.string(), end_time: z.string() });

const SlotStatus = z.enum(["free", "booked", "cancelled"]);

/** A patient's own appointment. */
export const Appointment = PatientSlot.extend({ status: SlotStatus });

/** What the therapist sees. */
export const Slot = Appointment.extend({ published: z.boolean(), patient_id: z.string().nullable() });

export type Patient = z.infer<typeof Patient>;
export type PatientLogin = z.infer<typeof PatientLogin>;
export type NewLogin = z.infer<typeof NewLogin>;
export type AppointmentConsent = z.infer<typeof AppointmentConsent>;
export type Consents = z.infer<typeof Consents>;
export type Note = z.infer<typeof Note>;
export type PatientNote = z.infer<typeof PatientNote>;
export type NoteUpload = z.infer<typeof NoteUpload>;
export type Transcript = z.infer<typeof Transcript>;
export type MedicalSource = z.infer<typeof MedicalSource>;
export type Brief = z.infer<typeof Brief>;
export type PatientSlot = z.infer<typeof PatientSlot>;
export type Appointment = z.infer<typeof Appointment>;
export type Slot = z.infer<typeof Slot>;
