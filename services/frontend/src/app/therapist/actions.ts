"use server";

// Writing and sharing notes. Note text is clinical: never logged, never in a URL or an error.
import { ApiError, type ApiErrorKind } from "../../lib/api/client";
import { createNote, deleteNote, publishNote, setConsent, updateNote } from "../../lib/api/records";
import { CONSENT_NOT_SAVED, consentErrorMessage } from "../../lib/recordings";
import { withSession } from "../../lib/session";
import { isNoteId, isPatientId, isSlotId, noteChangeErrorMessage, THERAPIST_MESSAGES, therapistErrorMessage } from "../../lib/therapist-text";

export type NoteResult = { ok: true } | { ok: false; message: string };

const refused = (message: string): NoteResult => ({ ok: false, message });

/** A 401 sends the user to /login; every other failure is a fixed Hebrew message. */
function asTherapist(
  work: (token: string) => Promise<unknown>,
  message: (kind: ApiErrorKind) => string = therapistErrorMessage,
): Promise<NoteResult> {
  return withSession("therapist", async (session): Promise<NoteResult> => {
    try {
      await work(session.token);
      return { ok: true };
    } catch (error) {
      if (error instanceof ApiError && error.kind !== "unauthorized") return refused(message(error.kind));
      throw error;
    }
  });
}

/** patientId is the page's route param. The service checks that the patient is this therapist's. */
export async function createNoteAction(
  patientId: string,
  input: { text: string; homework: string; fromBrief?: boolean; appointmentId?: string },
): Promise<NoteResult> {
  if (!isPatientId(patientId)) return refused(THERAPIST_MESSAGES.patientMissing);
  const text = typeof input?.text === "string" ? input.text.trim() : "";
  if (!text) return refused(THERAPIST_MESSAGES.emptyText);
  const homework = typeof input.homework === "string" ? input.homework.trim() : "";
  const mark = input.fromBrief === true ? ({ from_brief: true } as const) : {};
  // Present only when the form came from one meeting: a value that is not a slot id is refused, never sent.
  if (input.appointmentId !== undefined && !isSlotId(input.appointmentId)) return refused(THERAPIST_MESSAGES.meetingInvalid);
  const link = input.appointmentId !== undefined ? { appointment_id: input.appointmentId } : {};
  return asTherapist((token) => createNote(token, patientId, { text, homework: homework || null, ...mark, ...link }));
}

/** Text and homework of a written note. Both are sent every time: records-service clears a missing homework. */
export async function editNoteAction(patientId: string, noteId: string, input: { text: string; homework: string }): Promise<NoteResult> {
  if (!isPatientId(patientId)) return refused(THERAPIST_MESSAGES.patientMissing);
  if (!isNoteId(noteId)) return refused(THERAPIST_MESSAGES.noteMissing);
  const text = typeof input?.text === "string" ? input.text.trim() : "";
  if (!text) return refused(THERAPIST_MESSAGES.emptyText);
  const homework = typeof input.homework === "string" ? input.homework.trim() : "";
  return asTherapist((token) => updateNote(token, patientId, noteId, { text, homework: homework || null }), noteChangeErrorMessage);
}

/** A written note, a PDF or a recording: the service refuses 409 while one is being processed. */
export async function deleteNoteAction(patientId: string, noteId: string): Promise<NoteResult> {
  if (!isPatientId(patientId)) return refused(THERAPIST_MESSAGES.patientMissing);
  if (!isNoteId(noteId)) return refused(THERAPIST_MESSAGES.noteMissing);
  return asTherapist((token) => deleteNote(token, patientId, noteId), noteChangeErrorMessage);
}

export async function publishNoteAction(patientId: string, noteId: string, published: boolean): Promise<NoteResult> {
  if (!isPatientId(patientId)) return refused(THERAPIST_MESSAGES.patientMissing);
  if (!isNoteId(noteId)) return refused(THERAPIST_MESSAGES.noteMissing);
  if (typeof published !== "boolean") return refused(THERAPIST_MESSAGES.generic);
  return asTherapist((token) => publishNote(token, patientId, noteId, published));
}

/** The therapist's own side only: the service picks the side by the token's role. */
export async function setTherapistConsentAction(patientId: string, slotId: string, consent: boolean): Promise<NoteResult> {
  if (!isPatientId(patientId)) return refused(THERAPIST_MESSAGES.patientMissing);
  if (!isSlotId(slotId) || typeof consent !== "boolean") return refused(CONSENT_NOT_SAVED);
  return asTherapist((token) => setConsent(token, patientId, slotId, consent), consentErrorMessage);
}
