// One patient: the pre-session brief, session recordings (with each appointment's consent) and notes. Clinical text: never logged, never cached, never in the URL or metadata.
import Link from "next/link";

import { Alert } from "../../../../components/Alert";
import buttonStyles from "../../../../components/Button.module.css";
import { Sprout } from "../../../../components/Illustrations";
import { listSlots } from "../../../../lib/api/appointments";
import { ApiError } from "../../../../lib/api/client";
import { getBrief, getConsents, getPatient, listNotes } from "../../../../lib/api/records";
import { briefView } from "../../../../lib/brief";
import { getConfig } from "../../../../lib/config";
import { appointmentsLabel, sessionViews } from "../../../../lib/recordings";
import { noteViews } from "../../../../lib/therapist-text";
import { BriefSection } from "./BriefSection";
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
    const [patient, consents, notes, slots, brief] = await Promise.all([
      getPatient(token, id),
      getConsents(token, id),
      listNotes(token, id),
      // null when appointments cannot be read: the notes and recordings are still shown.
      listSlots(token).catch((error) => {
        if (error instanceof ApiError && error.kind !== "unauthorized") return null;
        throw error;
      }),
      // null when none is saved, "failed" when it cannot be read: the rest of the page is still shown.
      getBrief(token, id).catch((error) => {
        if (!(error instanceof ApiError) || error.kind === "unauthorized") throw error;
        return error.kind === "not-found" ? null : ("failed" as const);
      }),
    ]);
    return {
      brief: brief === null || brief === "failed" ? null : briefView(brief, timeZone),
      briefFailed: brief === "failed",
      gender: patient.gender ?? null,
      name: patient.display_name,
      notes: noteViews(notes, id, timeZone),
      sessions: sessionViews({ slots: slots ?? [], notes, consents, patientId: id, timeZone }),
      slotsFailed: slots === null,
    };
  });

  if ("error" in loaded) return <Alert tone="danger">{loaded.error}</Alert>;

  // The notes that have a row on this page, which a source of the brief can link to.
  const noteIds = [
    ...loaded.notes.map((note) => note.noteId),
    ...loaded.sessions.flatMap((session) => (session.recording ? [session.recording.noteId] : [])),
  ];

  return (
    <div className={styles.page}>
      <Link href="/therapist/patients" className={`tap-link ${styles.back}`}>
        חזרה לרשימת המטופלים
      </Link>
      <PatientTitle name={loaded.name} gender={loaded.gender} />
      {/* What to do now. The rest of the page follows. */}
      <section className={styles.briefPanel} aria-labelledby="brief-title">
        <div className={styles.briefMain}>
          <h2 id="brief-title" className={styles.briefTitle}>
            תקציר לפני פגישה
          </h2>
          {/* Keyed by patient: another patient's brief starts closed. */}
          <BriefSection
            key={id}
            patientId={id}
            saved={loaded.brief}
            loadFailed={loaded.briefFailed}
            noteIds={noteIds}
          />
        </div>
        <Sprout className={styles.sprout} />
      </section>
      <section className={styles.summaries} aria-labelledby="notes-title">
        <div className={styles.head}>
          <h2 id="notes-title">סיכומים</h2>
          <Link href={`/therapist/patients/${id}/new`} className={`${buttonStyles.button} ${buttonStyles.secondary} ${styles.create}`}>
            צור סיכום
          </Link>
        </div>
        {/* Keyed by patient: another patient's list starts collapsed, with no dialog. */}
        <PatientNotes key={id} patientId={id} notes={loaded.notes} />
      </section>
      <section aria-labelledby="recordings-title">
        <h2 id="recordings-title" className={styles.head}>
          <span>פגישות והקלטות</span>
          <span className={styles.kind}>{appointmentsLabel(loaded.sessions.length)}</span>
        </h2>
        {loaded.slotsFailed && <Alert tone="danger">לא הצלחנו לטעון את הפגישות. נסו שוב בעוד רגע.</Alert>}
        {/* A card per appointment, closed until opened, except a draft that waits for approval. */}
        <Recordings key={id} patientId={id} sessions={loaded.sessions} refreshMs={refreshSeconds * 1000} />
      </section>
    </div>
  );
}
