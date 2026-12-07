// The patient's shared summaries. Clinical text: never logged, never cached, never in the URL or metadata.
import { Alert } from "../../../components/Alert";
import { EmptyState } from "../../../components/EmptyState";
import { ApiError } from "../../../lib/api/client";
import { listPublishedNotes } from "../../../lib/api/records";
import { getConfig } from "../../../lib/config";
import { patientSummaries, type Summary } from "../../../lib/notes";
import { withSession } from "../../../lib/session";
import { NoteList } from "./NoteList";
import styles from "./notes.module.css";

export const dynamic = "force-dynamic";

export default async function Page() {
  const { APP_TIME_ZONE: timeZone } = getConfig();
  // The patient id comes from the session only. null means the list could not be loaded.
  const summaries = await withSession("patient", async (session): Promise<Summary[] | null> => {
    try {
      return patientSummaries(await listPublishedNotes(session.token, session.patientId), session.patientId, timeZone);
    } catch (error) {
      if (error instanceof ApiError && error.kind !== "unauthorized") return null;
      throw error; // a 401 goes to /login
    }
  });

  return (
    <section className={styles.card} aria-labelledby="notes-title">
      <header className={styles.head}>
        <h1 id="notes-title">הסיכומים שלי</h1>
        <p className={styles.hint}>סיכומים שהמטפל שיתף איתך</p>
      </header>
      {summaries === null ? (
        <Alert tone="danger">לא הצלחנו לטעון את הסיכומים. נסו שוב בעוד רגע.</Alert>
      ) : summaries.length === 0 ? (
        <EmptyState>המטפל עדיין לא שיתף סיכומים.</EmptyState>
      ) : (
        <NoteList summaries={summaries} />
      )}
    </section>
  );
}
