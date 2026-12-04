"use server";

import { redirect } from "next/navigation";

import { ApiError } from "../../lib/api/client";
import { listPatients } from "../../lib/api/records";
import { patientIdentity, therapistIdentity } from "../../lib/login";
import { HOME } from "../../lib/routes";
import { endSession, startSession, therapistToken } from "../../lib/session";
import type { PatientIdentity } from "../../lib/tokens";

export async function loginTherapist(form: FormData): Promise<void> {
  const identity = therapistIdentity(form.get("therapist_id"));
  if (!identity) redirect("/login?error=invalid-id");
  await startSession(identity);
  redirect(HOME.therapist);
}

export async function loginPatient(form: FormData): Promise<void> {
  let identity: PatientIdentity | null;
  try {
    identity = await patientIdentity(form.get("therapist_id"), form.get("patient_id"), (therapistId) =>
      listPatients(therapistToken(therapistId)),
    );
  } catch (error) {
    if (error instanceof ApiError) redirect(`/login?error=${error.kind}`);
    throw error;
  }
  if (!identity) redirect("/login?error=patient-not-in-list");
  await startSession(identity);
  redirect(HOME.patient);
}

export async function logout(): Promise<void> {
  await endSession();
  redirect("/login");
}
