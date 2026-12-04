// Dev login rules (M4.1 "Dev login"). Signing and the cookie are in session.ts.
import type { PatientIdentity, TherapistIdentity } from "./tokens";

// What a therapist may type as an id. It becomes the token's sub and the DynamoDB partition key.
const ID = /^[A-Za-z0-9_-]{1,64}$/;

function cleanId(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const id = raw.trim();
  return ID.test(id) ? id : null;
}

export function therapistIdentity(raw: unknown): TherapistIdentity | null {
  const therapistId = cleanId(raw);
  return therapistId ? { role: "therapist", therapistId } : null;
}

/** Only a patient id from the therapist's own list (records-service GET /patients) can be signed in. */
export async function patientIdentity(
  rawTherapistId: unknown,
  rawPatientId: unknown,
  listPatients: (therapistId: string) => Promise<{ patient_id: string }[]>,
): Promise<PatientIdentity | null> {
  const therapist = therapistIdentity(rawTherapistId);
  if (!therapist || typeof rawPatientId !== "string" || rawPatientId === "") return null;
  const patients = await listPatients(therapist.therapistId);
  if (!patients.some((patient) => patient.patient_id === rawPatientId)) return null;
  return { role: "patient", therapistId: therapist.therapistId, patientId: rawPatientId };
}
