// One patient: consent, session recordings and notes. Clinical text: never logged, never cached, never in the URL or metadata.
import Link from "next/link";

import { Alert } from "../../../../components/Alert";
import buttonStyles from "../../../../components/Button.module.css";
import { ConsentControl } from "../../../../components/ConsentControl";
import { listSlots } from "../../../../lib/api/appointments";
import { ApiError } from "../../../../lib/api/client";
import { getPatient, listNotes } from "../../../../lib/api/records";
import { getConfig } from "../../../../lib/config";
import { sessionViews } from "../../../../lib/recordings";
import { noteViews } from "../../../../lib/therapist-text";
import { setTherapistConsentAction } from "../../actions";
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
    const [patient, notes, slots] = await Promise.all([
      getPatient(token, id),
      listNotes(token, id),
      // null when appointments cannot be read: the notes and recordings are still shown.
      listSlots(token, { to: now.toISOString() }).catch((error) => {
        if (error instanceof ApiError && error.kind !== "unauthorized") return null;
        throw error;
      }),
    ]);
    return {
      name: patient.display_name,
      consent: patient.consent,
      notes: noteViews(notes, id, timeZone),
      sessions: sessionViews({ slots: slots ?? [], notes, patientId: id, timeZone, now }),
      slotsFailed: slots === null,
    };
  });

  if ("error" in loaded) return <Alert tone="danger">{loaded.error}</Alert>;

  const { consent } = loaded;

  return (
    <div className={styles.page}>
      <Link href="/therapist/patients">חזרה לרשימת המטופלים</Link>
      <PatientTitle name={loaded.name} />
      <section className={styles.card} aria-labelledby="consent-title">
        <h2 id="consent-title" className={styles.head}>
          הסכמה להקלטה
        </h2>
        <ConsentControl
          key={id}
          mine={consent.therapist.granted}
          other={consent.patient.granted}
          otherName="הסכמת המטופל/ת"
          action={setTherapistConsentAction.bind(null, id)}
        />
      </section>
      <section className={styles.card} aria-labelledby="recordings-title">
        <h2 id="recordings-title" className={styles.head}>
          פגישות והקלטות
        </h2>
        {loaded.slotsFailed && <Alert tone="danger">לא הצלחנו לטעון את הפגישות. נסו שוב בעוד רגע.</Alert>}
        <Recordings
          key={id}
          patientId={id}
          sessions={loaded.sessions}
          consented={consent.patient.granted && consent.therapist.granted}
          refreshMs={refreshSeconds * 1000}
        />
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
