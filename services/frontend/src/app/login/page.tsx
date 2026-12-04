// Dev login (M4.1). The container health check requests this page: without query
// parameters it calls no service.
import { EmptyState } from "../../components/EmptyState";
import { FormError } from "../../components/FormError";
import { ApiError } from "../../lib/api/client";
import { listPatients } from "../../lib/api/records";
import type { Patient } from "../../lib/api/schemas";
import { therapistIdentity } from "../../lib/login";
import { messageFor } from "../../lib/messages.he";
import { therapistToken } from "../../lib/session";
import { loginPatient, loginTherapist } from "./actions";
import styles from "./login.module.css";

const DEMO_THERAPIST = "therapist-demo";

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

async function patientsOf(rawTherapistId: string): Promise<{ therapistId: string; patients: Patient[] } | { error: string }> {
  const therapist = therapistIdentity(rawTherapistId);
  if (!therapist) return { error: messageFor("invalid-id") };
  try {
    return { therapistId: therapist.therapistId, patients: await listPatients(therapistToken(therapist.therapistId)) };
  } catch (error) {
    if (error instanceof ApiError) return { error: messageFor(error.kind) };
    throw error;
  }
}

export default async function LoginPage({ searchParams }: Props) {
  const params = await searchParams;
  const error = typeof params.error === "string" ? params.error : undefined;
  const therapist = typeof params.therapist === "string" ? params.therapist : undefined;
  const lookup = therapist === undefined ? null : await patientsOf(therapist);

  return (
    <main className={styles.page}>
      <h1>TheraBrief: כניסה</h1>
      <p className={styles.note}>כניסת פיתוח: כל אחד שמגיע לכאן יכול להיכנס כל מטפל/ת או מטופל/ת. נתונים בדויים בלבד.</p>
      {error && <FormError>{messageFor(error)}</FormError>}

      <div className={styles.cards}>
        <section className={styles.card} aria-labelledby="therapist-title">
          <h2 id="therapist-title">כניסה כמטפל/ת</h2>
          <form action={loginTherapist} className={styles.form}>
            <div>
              <label htmlFor="therapist_id">מזהה מטפל/ת</label>
              <input id="therapist_id" name="therapist_id" required maxLength={64} defaultValue={DEMO_THERAPIST} className="ltr" autoComplete="off" />
            </div>
            <button type="submit">כניסה</button>
          </form>
        </section>

        <section className={styles.card} aria-labelledby="patient-title">
          <h2 id="patient-title">כניסה כמטופל/ת</h2>
          <form method="get" action="/login" className={styles.form}>
            <div>
              <label htmlFor="therapist">מזהה המטפל/ת שלך</label>
              <input id="therapist" name="therapist" required maxLength={64} defaultValue={therapist ?? DEMO_THERAPIST} className="ltr" autoComplete="off" />
            </div>
            <button type="submit" className="secondary">
              הצגת המטופלים
            </button>
          </form>

          {lookup && "error" in lookup && <FormError>{lookup.error}</FormError>}
          {lookup && "patients" in lookup && lookup.patients.length === 0 && (
            <EmptyState>אין מטופלים למטפל/ת הזה/ו. היכנסו כמטפל/ת והוסיפו מטופל/ת, או הריצו את npm run seed:local.</EmptyState>
          )}
          {lookup && "patients" in lookup && lookup.patients.length > 0 && (
            <form action={loginPatient} className={styles.form}>
              <input type="hidden" name="therapist_id" value={lookup.therapistId} />
              <div>
                <label htmlFor="patient_id">בחירת מטופל/ת</label>
                <select id="patient_id" name="patient_id" required>
                  {lookup.patients.map((patient) => (
                    <option key={patient.patient_id} value={patient.patient_id}>
                      {patient.display_name}
                    </option>
                  ))}
                </select>
              </div>
              <button type="submit">כניסה</button>
            </form>
          )}
        </section>
      </div>
    </main>
  );
}
