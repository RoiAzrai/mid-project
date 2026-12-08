// One patient: their notes. Clinical text: never logged, never cached, never in the URL or metadata.
import Link from "next/link";

import { Alert } from "../../../../components/Alert";
import buttonStyles from "../../../../components/Button.module.css";
import { getPatient, listNotes } from "../../../../lib/api/records";
import { getConfig } from "../../../../lib/config";
import { noteViews } from "../../../../lib/therapist-text";
import { loadPatient } from "./load-patient";
import styles from "./patient.module.css";
import { PatientTitle } from "./PatientTitle";
import { PatientNotes } from "./TherapistNoteList";

export const dynamic = "force-dynamic";

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { APP_TIME_ZONE: timeZone } = getConfig();

  const loaded = await loadPatient(id, async (token) => {
    const [patient, notes] = await Promise.all([getPatient(token, id), listNotes(token, id)]);
    return { name: patient.display_name, notes: noteViews(notes, id, timeZone) };
  });

  if ("error" in loaded) return <Alert tone="danger">{loaded.error}</Alert>;

  return (
    <div className={styles.page}>
      <Link href="/therapist/patients">חזרה לרשימת המטופלים</Link>
      <PatientTitle name={loaded.name} />
      <section className={styles.card} aria-labelledby="notes-title">
        <div className={styles.head}>
          <h2 id="notes-title">סיכומים</h2>
          <Link href={`/therapist/patients/${id}/new`} className={`${buttonStyles.button} ${buttonStyles.primary} ${styles.create}`}>
            צור סיכום
          </Link>
        </div>
        {/* Keyed by patient: another patient's list starts collapsed, with no dialog. */}
        <PatientNotes key={id} patientId={id} notes={loaded.notes} />
      </section>
    </div>
  );
}
