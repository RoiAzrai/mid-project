"use server";

// Session recordings. The transcript and the summary are clinical: never logged, never in a URL or
// an error. The browser gets the S3 upload form and playback link, never a token or a service URL.
import { ApiError } from "../../../../lib/api/client";
import { approveNote, createRecordingUpload, finishUpload, getAudioUrl, getTranscript } from "../../../../lib/api/records";
import type { Transcript } from "../../../../lib/api/schemas";
import { isAudioContentType, recordingMessage, type RecordingStep } from "../../../../lib/recordings";
import { withSession } from "../../../../lib/session";
import { isNoteId, isPatientId, isSlotId } from "../../../../lib/therapist-text";

type Refused = { ok: false; message: string };
export type ActionResult<T = object> = ({ ok: true } & T) | Refused;

/** A 401 sends the user to /login; every other failure is a fixed Hebrew message. */
function run<T extends object>(step: RecordingStep, work: (token: string) => Promise<T>): Promise<ActionResult<T>> {
  return withSession("therapist", async (session): Promise<ActionResult<T>> => {
    try {
      return { ok: true, ...(await work(session.token)) };
    } catch (error) {
      if (error instanceof ApiError && error.kind !== "unauthorized") return { ok: false, message: recordingMessage(step, error.kind) };
      throw error;
    }
  });
}

const missing = (step: RecordingStep): Refused => ({ ok: false, message: recordingMessage(step, "not-found") });

export async function createRecordingUploadAction(
  patientId: string,
  appointmentId: string,
  contentType: string,
): Promise<ActionResult<{ noteId: string; url: string; fields: Record<string, string> }>> {
  if (!isPatientId(patientId) || !isSlotId(appointmentId) || !isAudioContentType(contentType)) return missing("upload");
  return run("upload", async (token) => {
    const { note, upload } = await createRecordingUpload(token, patientId, appointmentId, contentType);
    return { noteId: note.note_id, url: upload.url, fields: upload.fields };
  });
}

export async function finishRecordingUploadAction(patientId: string, noteId: string): Promise<ActionResult> {
  if (!isPatientId(patientId) || !isNoteId(noteId)) return missing("finish");
  return run("finish", async (token) => {
    await finishUpload(token, patientId, noteId);
    return {};
  });
}

export async function approveRecordingAction(patientId: string, noteId: string): Promise<ActionResult> {
  if (!isPatientId(patientId) || !isNoteId(noteId)) return missing("approve");
  return run("approve", async (token) => {
    await approveNote(token, patientId, noteId);
    return {};
  });
}

export async function loadTranscriptAction(patientId: string, noteId: string): Promise<ActionResult<{ segments: Transcript["segments"] }>> {
  if (!isPatientId(patientId) || !isNoteId(noteId)) return missing("transcript");
  return run("transcript", async (token) => ({ segments: (await getTranscript(token, patientId, noteId)).segments }));
}

export async function loadAudioUrlAction(patientId: string, noteId: string): Promise<ActionResult<{ url: string }>> {
  if (!isPatientId(patientId) || !isNoteId(noteId)) return missing("audio");
  return run("audio", async (token) => ({ url: (await getAudioUrl(token, patientId, noteId)).url }));
}
