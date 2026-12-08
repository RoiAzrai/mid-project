// One patient: session recordings (with each appointment's consent) and notes. Clinical text: never logged, never cached, never in the URL or metadata.
import Link from "next/link";

import { Alert } from "../../../../components/Alert";
import buttonStyles from "../../../../components/Button.module.css";
import { listSlots } from "../../../../lib/api/appointments";
import { ApiError } from "../../../../lib/api/client";
import { getConsents, getPatient, listNotes } from "../../../../lib/api/records";
import { getConfig } from "../../../../lib/config";
import { sessionViews } from "../../../../lib/recordings";
import { noteViews } from "../../../../lib/therapist-text";
import { loadPatient } from "./load-patient";
import styles from "./patient.module.css";
import { PatientTitle } from "./PatientTitle";
import { Recordings } from "./Recordings";
import { PatientNotes } from "./TherapistNoteList";

export const dynamic = "force-dynamic";

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { APP_TIME_ZONE: timeZone, RECORDINGS_REFRESH_SECONDS: refreshSeconds } = getConfig();

  const loaded = await loadPatient(id, async (token) => {
    const now = new Date();
    const [patient, consents, notes, slots] = await Promise.all([
      getPatient(token, id),
      getConsents(token, id),
      listNotes(token, id),
      // null when appointments cannot be read: the notes and recordings are still shown.
      listSlots(token).catch((error) => {
        if (error instanceof ApiError && error.kind !== "unauthorized") return null;
        throw error;
      }),
    ]);
    return {
      name: patient.display_name,
      notes: noteViews(notes, id, timeZone),
      sessions: sessionViews({ slots: slots ?? [], notes, consents, patientId: id, timeZone, now }),
      slotsFailed: slots === null,
    };
  });

  if ("error" in loaded) return <Alert tone="danger">{loaded.error}</Alert>;

  return (
    <div className={styles.page}>
      <Link href="/therapist/patients">חזרה לרשימת המטופלים</Link>
      <PatientTitle name={loaded.name} />
      <section className={styles.card} aria-labelledby="recordings-title">
        <h2 id="recordings-title" className={styles.head}>
          פגישות והקלטות
        </h2>
        {loaded.slotsFailed && <Alert tone="danger">לא הצלחנו לטעון את הפגישות. נסו שוב בעוד רגע.</Alert>}
        <Recordings key={id} patientId={id} sessions={loaded.sessions} refreshMs={refreshSeconds * 1000} />
      </section>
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
