// One patient: the pre-session brief, the meetings to come, every meeting that started with its summary, and what is not linked to a meeting. Clinical text: never logged, never cached, never in the URL or metadata.
import { Alert } from "../../../../components/Alert";
import { Sprout } from "../../../../components/Illustrations";
import { listSlots } from "../../../../lib/api/appointments";
import { ApiError } from "../../../../lib/api/client";
import { getBrief, getConsents, getPatient, getPatientLogin, listNotes } from "../../../../lib/api/records";
import { briefView } from "../../../../lib/brief";
import { getConfig } from "../../../../lib/config";
import { patientMeetings } from "../../../../lib/meetings";
import { appointmentsLabel } from "../../../../lib/recordings";
import { CurrentPatient } from "../../CurrentPatient";
import { BriefSection } from "./BriefSection";
import { LoginCard } from "./LoginCard";
import { loadPatient } from "./load-patient";
import { Meetings } from "./Meetings";
import styles from "./patient.module.css";
import { PatientTitle } from "./PatientTitle";
import { Recordings } from "./Recordings";
import { PatientNotes } from "./TherapistNoteList";
import { UpcomingCard } from "./UpcomingCard";

export const dynamic = "force-dynamic";

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { APP_TIME_ZONE: timeZone, RECORDINGS_REFRESH_SECONDS: refreshSeconds, AUTH_MODE: authMode } = getConfig();

  const loaded = await loadPatient(id, async (token, _, owner) => {
    const [patient, consents, notes, slots, brief, login] = await Promise.all([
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
      // null when it cannot be read: the rest of the page is still shown.
      authMode === "cognito"
        ? getPatientLogin(token, id).catch((error) => {
            if (error instanceof ApiError && error.kind !== "unauthorized") return null;
            throw error;
          })
        : null,
    ]);
    const grouped = patientMeetings({ slots: slots ?? [], notes, consents, patientId: id, timeZone, now: new Date() });
    return {
      brief: brief === null || brief === "failed" ? null : briefView(brief, timeZone),
      briefFailed: brief === "failed",
      gender: patient.gender ?? null,
      login,
      owner,
      name: patient.display_name,
      ...grouped,
      // The notes that have a row on this page, which a source of the brief can link to.
      noteIds: [
        ...grouped.legacyNotes.map((note) => note.noteId),
        ...grouped.meetings.flatMap((meeting) => meeting.notes.map((note) => note.noteId)),
        ...[...grouped.meetings.map((meeting) => meeting.session), ...grouped.legacySessions].flatMap((session) => (session.recording ? [session.recording.noteId] : [])),
      ],
      slotsFailed: slots === null,
    };
  });

  if ("error" in loaded) return <Alert tone="danger">{loaded.error}</Alert>;

  return (
    <div className={styles.page}>
      <CurrentPatient key={id} owner={loaded.owner} name={loaded.name} />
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
            noteIds={loaded.noteIds}
          />
        </div>
        <Sprout className={styles.sprout} />
      </section>
      {loaded.slotsFailed && <Alert tone="danger">לא הצלחנו לטעון את הפגישות. נסו שוב בעוד רגע.</Alert>}
      {/* Keyed by patient: another patient's card starts closed. */}
      <UpcomingCard key={`upcoming-${id}`} meetings={loaded.upcoming} />
      <section aria-labelledby="meetings-title">
        <h2 id="meetings-title" className={styles.head}>
          <span>פגישות וסיכומים</span>
          <span className={styles.kind}>{appointmentsLabel(loaded.meetings.length)}</span>
        </h2>
        {/* Keyed by patient: another patient's rows start closed. */}
        <Meetings key={id} patientId={id} meetings={loaded.meetings} refreshMs={refreshSeconds * 1000} />
      </section>
      {(loaded.legacyNotes.length > 0 || loaded.legacySessions.length > 0) && (
        <section className={styles.legacy} aria-labelledby="legacy-title">
          <h2 id="legacy-title" className={styles.head}>
            סיכומים וקבצים שאינם משויכים לפגישה
          </h2>
          {loaded.legacyNotes.length > 0 && <PatientNotes key={id} patientId={id} notes={loaded.legacyNotes} />}
          {loaded.legacySessions.length > 0 && <Recordings key={`recordings-${id}`} patientId={id} sessions={loaded.legacySessions} refreshMs={refreshSeconds * 1000} />}
        </section>
      )}
      {/* Keyed by patient: a password shown for one patient never stays on another's page. */}
      {authMode === "cognito" && <LoginCard key={`login-${id}`} patientId={id} login={loaded.login} />}
    </div>
  );
}
