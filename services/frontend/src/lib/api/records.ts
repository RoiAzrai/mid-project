// records-service endpoints used by the screens (build-plan "M4.1 contracts" and "M7 contracts").
import { z } from "zod";

import { callService } from "./client";
import {
  AppointmentConsent,
  AudioUrl,
  Brief,
  Consents,
  DeletedBrief,
  DeletedNote,
  MedicalSource,
  MedicalSourceDownload,
  MedicalSourceUpload,
  NewLogin,
  Note,
  NoteUpload,
  Patient,
  PatientLogin,
  PatientNote,
  Transcript,
} from "./schemas";

const patient = (patientId: string) => `/patients/${encodeURIComponent(patientId)}`;
const note = (patientId: string, noteId: string) => `${patient(patientId)}/notes/${encodeURIComponent(noteId)}`;

export type PatientInput = {
  display_name: string;
  gender: "female" | "male";
  treatment_approaches: string[];
  focus_topics: string[];
  index_event: string | null;
};

export const listPatients = (token: string) =>
  callService("records", "/patients", { token, schema: z.array(Patient) });

export const createPatient = (token: string, input: PatientInput) =>
  callService("records", "/patients", { token, method: "POST", body: input, schema: Patient });

export const getPatient = (token: string, patientId: string) =>
  callService("records", patient(patientId), { token, schema: Patient });

/** The three login routes exist only in AUTH_MODE=cognito. */
export const getPatientLogin = (token: string, patientId: string) =>
  callService("records", `${patient(patientId)}/login`, { token, schema: PatientLogin });

/** 409 when there already is one. */
export const createPatientLogin = (token: string, patientId: string) =>
  callService("records", `${patient(patientId)}/login`, { token, method: "POST", schema: NewLogin });

/** 404 when there is none. */
export const resetPatientLogin = (token: string, patientId: string) =>
  callService("records", `${patient(patientId)}/login/reset`, { token, method: "POST", schema: NewLogin });

export const getConsents = (token: string, patientId: string) =>
  callService("records", `${patient(patientId)}/consents`, { token, schema: Consents });

/** Writes the caller's own side only. appointmentId is the appointments-service slot id. */
export const setConsent = (token: string, patientId: string, appointmentId: string, consent: boolean) =>
  callService("records", `${patient(patientId)}/consents/${encodeURIComponent(appointmentId)}`, {
    token,
    method: "PUT",
    body: { consent },
    schema: AppointmentConsent,
  });

/** The saved brief; 404 when none was created. */
export const getBrief = (token: string, patientId: string) =>
  callService("records", `${patient(patientId)}/brief`, { token, schema: Brief });

/** 404 when none is saved. */
export const deleteBrief = (token: string, patientId: string) =>
  callService("records", `${patient(patientId)}/brief`, { token, method: "DELETE", schema: DeletedBrief });

/** The therapist's view: every note of the patient. */
export const listNotes = (token: string, patientId: string) =>
  callService("records", `${patient(patientId)}/notes`, { token, schema: z.array(Note) });

/** One note of the therapist's patient (records-service GET {p}/notes/{id}). */
export const getNote = (token: string, patientId: string, noteId: string) =>
  callService("records", note(patientId, noteId), { token, schema: Note });

/** The patient's view: published notes only (the service filters them). */
export const listPublishedNotes = (token: string, patientId: string) =>
  callService("records", `${patient(patientId)}/notes`, { token, schema: z.array(PatientNote) });

export const createNote = (token: string, patientId: string, input: { text: string; homework: string | null; appointment_id: string }) =>
  callService("records", `${patient(patientId)}/notes`, { token, method: "POST", body: input, schema: Note });

/** Text and homework of a written note. Both are sent every time: a missing homework is cleared. */
export const updateNote = (token: string, patientId: string, noteId: string, input: { text: string; homework: string | null }) =>
  callService("records", note(patientId, noteId), { token, method: "PATCH", body: input, schema: Note });

/** Any note of the therapist's patient. The service answers 409 while it is being processed. */
export const deleteNote = (token: string, patientId: string, noteId: string) =>
  callService("records", note(patientId, noteId), { token, method: "DELETE", schema: DeletedNote });

export const publishNote = (token: string, patientId: string, noteId: string, published: boolean) =>
  callService("records", `${note(patientId, noteId)}/publish`, {
    token,
    method: "PUT",
    body: { published },
    schema: Note,
  });

/** No screen uploads a PDF yet. */
export const createPdfUpload = (token: string, patientId: string) =>
  callService("records", `${patient(patientId)}/notes/upload`, {
    token,
    method: "POST",
    body: { type: "pdf", content_type: "application/pdf" },
    schema: NoteUpload,
  });

export const approveNote = (token: string, patientId: string, noteId: string) =>
  callService("records", `${note(patientId, noteId)}/approve`, { token, method: "POST", schema: Note });

/** appointmentId is the appointments-service slot id. */
export const createRecordingUpload = (token: string, patientId: string, appointmentId: string, contentType: string) =>
  callService("records", `${patient(patientId)}/notes/upload`, {
    token,
    method: "POST",
    body: { type: "audio", content_type: contentType, appointment_id: appointmentId },
    schema: NoteUpload,
  });

/** Tells the service the file is in S3: transcription starts. */
export const finishUpload = (token: string, patientId: string, noteId: string) =>
  callService("records", `${note(patientId, noteId)}/uploaded`, { token, method: "POST", schema: Note });

export const getTranscript = (token: string, patientId: string, noteId: string) =>
  callService("records", `${note(patientId, noteId)}/transcript`, { token, schema: Transcript });

export const getAudioUrl = (token: string, patientId: string, noteId: string) =>
  callService("records", `${note(patientId, noteId)}/audio-url`, { token, schema: AudioUrl });

// The clinic handbook: shared by the whole clinic, never patient data (records-service clinic.py).
const source = (sourceId: string) => `/clinic/files/${encodeURIComponent(sourceId)}`;

export const listMedicalSources = (token: string) =>
  callService("records", "/clinic/files", { token, schema: z.array(MedicalSource) });

export const createMedicalSource = (token: string, input: { name: string; content_type: string; title: string; version: string }) =>
  callService("records", "/clinic/files", { token, method: "POST", body: input, schema: MedicalSourceUpload });

/** Called once the file is in S3: the service checks it, indexes it and keeps it, or removes it. */
export const finishMedicalSource = (token: string, sourceId: string) =>
  callService("records", `${source(sourceId)}/finished`, { token, method: "POST", schema: MedicalSource });

export const deleteMedicalSource = (token: string, sourceId: string) =>
  callService("records", source(sourceId), { token, method: "DELETE", schema: z.object({ id: z.string(), deleted: z.boolean() }) });

export const getMedicalSourceUrl = (token: string, sourceId: string) =>
  callService("records", `${source(sourceId)}/download`, { token, schema: MedicalSourceDownload });
