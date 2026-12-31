"use server";

// Adding a patient and their login, AUTH_MODE=cognito only. A temporary password is returned to the screen that asked,
// once: never logged, stored or put in a URL.
import { ApiError, type ApiErrorKind } from "../../../lib/api/client";
import { createPatient, createPatientLogin, resetPatientLogin } from "../../../lib/api/records";
import type { NewLogin } from "../../../lib/api/schemas";
import { getConfig } from "../../../lib/config";
import { messageFor } from "../../../lib/messages.he";
import { addPatientErrorMessage, createLoginErrorMessage, resetLoginErrorMessage, type ShownLogin } from "../../../lib/patient-login";
import { withSession } from "../../../lib/session";
import { isPatientId, THERAPIST_MESSAGES } from "../../../lib/therapist-text";

type Failed = { ok: false; message: string };
export type LoginResult = { ok: true; login: ShownLogin } | Failed;
/** `login` is null when the patient was added and the login was not. */
export type AddResult = { ok: true; patientId: string; login: ShownLogin | null } | Failed;

/** The service's limit (records-service patients.py). */
const MAX_NAME_LENGTH = 200;

const refused = (message: string): Failed => ({ ok: false, message });
const shown = (login: NewLogin): ShownLogin => ({ username: login.username, password: login.temporary_password });

/** A 401 sends the user to /login; every other failure is a fixed Hebrew message. */
function asTherapist<T>(work: (token: string) => Promise<T>, message: (kind: ApiErrorKind) => string): Promise<T | Failed> {
  return withSession("therapist", async (session) => {
    if (getConfig().AUTH_MODE !== "cognito") return refused(THERAPIST_MESSAGES.generic);
    try {
      return await work(session.token);
    } catch (error) {
      if (error instanceof ApiError && error.kind !== "unauthorized") return refused(message(error.kind));
      throw error;
    }
  });
}

export async function addPatientAction(input: { name: string; gender: string }): Promise<AddResult> {
  const name = typeof input?.name === "string" ? input.name.trim() : "";
  const gender = input?.gender;
  if (!name || name.length > MAX_NAME_LENGTH || (gender !== "female" && gender !== "male")) return refused(messageFor("invalid-input"));
  return asTherapist(async (token): Promise<AddResult> => {
    const patient = await createPatient(token, { display_name: name, gender, treatment_approaches: [], focus_topics: [], index_event: null });
    try {
      return { ok: true, patientId: patient.patient_id, login: shown(await createPatientLogin(token, patient.patient_id)) };
    } catch (error) {
      // The patient stays. Their page shows "אין כניסה" and a button to try again.
      if (error instanceof ApiError && error.kind !== "unauthorized") return { ok: true, patientId: patient.patient_id, login: null };
      throw error;
    }
  }, addPatientErrorMessage);
}

export async function createLoginAction(patientId: string): Promise<LoginResult> {
  if (!isPatientId(patientId)) return refused(THERAPIST_MESSAGES.patientMissing);
  return asTherapist(async (token): Promise<LoginResult> => ({ ok: true, login: shown(await createPatientLogin(token, patientId)) }), createLoginErrorMessage);
}

export async function resetLoginAction(patientId: string): Promise<LoginResult> {
  if (!isPatientId(patientId)) return refused(THERAPIST_MESSAGES.patientMissing);
  return asTherapist(async (token): Promise<LoginResult> => ({ ok: true, login: shown(await resetPatientLogin(token, patientId)) }), resetLoginErrorMessage);
}
