// The patient's own consent to recording sessions.
import { Alert } from "../../../components/Alert";
import { ConsentControl } from "../../../components/ConsentControl";
import { ApiError } from "../../../lib/api/client";
import { getConsent } from "../../../lib/api/records";
import { withSession } from "../../../lib/session";
import { setPatientConsentAction } from "../actions";
import styles from "./consent.module.css";

export const dynamic = "force-dynamic";

export default async function Page() {
  // The patient id comes from the session only. null means consent could not be loaded.
  const consent = await withSession("patient", async (session) => {
    try {
      return await getConsent(session.token, session.patientId);
    } catch (error) {
      if (error instanceof ApiError && error.kind !== "unauthorized") return null;
      throw error; // a 401 goes to /login
    }
  });

  return (
    <section className={styles.card} aria-labelledby="consent-title">
      <h1 id="consent-title">הסכמה להקלטה</h1>
      <p className={styles.hint}>פגישה מוקלטת ומסוכמת רק כששני הצדדים מסכימים. אפשר לבטל את ההסכמה בכל עת.</p>
      {consent === null ? (
        <Alert tone="danger">לא הצלחנו לטעון את ההסכמה. נסו שוב בעוד רגע.</Alert>
      ) : (
        <ConsentControl
          mine={consent.patient.granted}
          other={consent.therapist.granted}
          otherName="הסכמת המטפל/ת"
          action={setPatientConsentAction}
        />
      )}
    </section>
  );
}
