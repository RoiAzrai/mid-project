// records-service endpoints used by the M4 screens (build-plan "M4.1 contracts").
import { z } from "zod";

import { callService } from "./client";
import { Consent, Note, NoteUpload, Patient, PatientNote } from "./schemas";

const patient = (patientId: string) => `/patients/${encodeURIComponent(patientId)}`;
const note = (patientId: string, noteId: string) => `${patient(patientId)}/notes/${encodeURIComponent(noteId)}`;

export type PatientInput = {
  display_name: string;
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

export const getConsent = (token: string, patientId: string) =>
  callService("records", `${patient(patientId)}/consent`, { token, schema: Consent });

export const setConsent = (token: string, patientId: string, consent: boolean) =>
  callService("records", `${patient(patientId)}/consent`, { token, method: "PUT", body: { consent }, schema: Consent });

/** The therapist's view: every note of the patient. */
export const listNotes = (token: string, patientId: string) =>
  callService("records", `${patient(patientId)}/notes`, { token, schema: z.array(Note) });

/** The patient's view: published notes only (the service filters them). */
export const listPublishedNotes = (token: string, patientId: string) =>
  callService("records", `${patient(patientId)}/notes`, { token, schema: z.array(PatientNote) });

export const createNote = (token: string, patientId: string, input: { text: string; homework: string | null }) =>
  callService("records", `${patient(patientId)}/notes`, { token, method: "POST", body: input, schema: Note });

export const publishNote = (token: string, patientId: string, noteId: string, published: boolean) =>
  callService("records", `${note(patientId, noteId)}/publish`, {
    token,
    method: "PUT",
    body: { published },
    schema: Note,
  });

/** PDF only in M4: audio upload has no screen. */
export const createPdfUpload = (token: string, patientId: string) =>
  callService("records", `${patient(patientId)}/notes/upload`, {
    token,
    method: "POST",
    body: { type: "pdf", content_type: "application/pdf" },
    schema: NoteUpload,
  });

export const approveNote = (token: string, patientId: string, noteId: string) =>
  callService("records", `${note(patientId, noteId)}/approve`, { token, method: "POST", schema: Note });
