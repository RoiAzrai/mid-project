// The clinic's medical sources: the handbook files the assistant and the brief use. Shared by the clinic,
// never patient data. The list is read on each visit, so a change shows at once.
import { Alert } from "../../../components/Alert";
import { ApiError } from "../../../lib/api/client";
import { listMedicalSources } from "../../../lib/api/records";
import { getConfig } from "../../../lib/config";
import { SOURCE_TEXT, sourceRow, type SourceRow } from "../../../lib/medical-sources";
import { withSession } from "../../../lib/session";
import styles from "./medical-sources.module.css";
import { SourcesScreen } from "./SourcesScreen";

export const dynamic = "force-dynamic";

export default async function Page() {
  // null means the list could not be loaded.
  const { APP_TIME_ZONE: timeZone } = getConfig();
  const loaded = await withSession("therapist", async (session): Promise<SourceRow[] | null> => {
    try {
      return (await listMedicalSources(session.token)).map((file) => sourceRow(file, session.therapistId, timeZone));
    } catch (error) {
      if (error instanceof ApiError && error.kind !== "unauthorized") return null;
      throw error; // a 401 goes to /login
    }
  });

  return (
    <section className={styles.card} aria-labelledby="medical-sources-title">
      <header className={styles.head}>
        <h1 id="medical-sources-title">{SOURCE_TEXT.heading}</h1>
        <p className={styles.helper}>{SOURCE_TEXT.helper}</p>
        <p className={styles.warning} role="note">
          {SOURCE_TEXT.warning}
        </p>
      </header>
      {loaded === null ? (
        <Alert tone="danger">לא הצלחנו לטעון את מאגר המקורות. נסו שוב בעוד רגע.</Alert>
      ) : (
        <SourcesScreen rows={loaded} />
      )}
    </section>
  );
}
