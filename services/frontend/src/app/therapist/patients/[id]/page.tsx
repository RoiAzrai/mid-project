// One patient: write a note, and share the written ones. Clinical text: never logged, never cached,
// never in the URL or metadata.
import { Alert } from "../../../../components/Alert";
import { ApiError } from "../../../../lib/api/client";
import { getPatient, listNotes } from "../../../../lib/api/records";
import { getConfig } from "../../../../lib/config";
import { withSession } from "../../../../lib/session";
import { isPatientId, noteViews, THERAPIST_MESSAGES, type NoteView } from "../../../../lib/therapist-text";
import styles from "./patient.module.css";
import { PatientNotes } from "./TherapistNoteList";

export const dynamic = "force-dynamic";

type Loaded = { name: string; notes: NoteView[] } | { error: string };

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { APP_TIME_ZONE: timeZone } = getConfig();

  const loaded = await withSession("therapist", async (session): Promise<Loaded> => {
    if (!isPatientId(id)) return { error: THERAPIST_MESSAGES.patientMissing };
    try {
      const [patient, notes] = await Promise.all([getPatient(session.token, id), listNotes(session.token, id)]);
      return { name: patient.display_name, notes: noteViews(notes, id, timeZone) };
    } catch (error) {
      if (!(error instanceof ApiError) || error.kind === "unauthorized") throw error; // a 401 goes to /login
      // Only a 403 says something about the patient. Nothing else here is about one note.
      return { error: error.kind === "forbidden" ? THERAPIST_MESSAGES.patientMissing : THERAPIST_MESSAGES.generic };
    }
  });

  if ("error" in loaded) return <Alert tone="danger">{loaded.error}</Alert>;

  return (
    <section className={styles.card} aria-labelledby="patient-title">
      <h1 id="patient-title" className={styles.name}>
        <bdi>{loaded.name}</bdi>
      </h1>
      {/* Keyed by patient: opening another one starts with an empty form and no message. */}
      <PatientNotes key={id} patientId={id} notes={loaded.notes} />
    </section>
  );
}
