// The patient's own consent to recording, one per booked appointment, past and upcoming.
import { Alert } from "../../../components/Alert";
import { ConsentControl } from "../../../components/ConsentControl";
import { EmptyState } from "../../../components/EmptyState";
import { listAppointments } from "../../../lib/api/appointments";
import { ApiError } from "../../../lib/api/client";
import { getConsents } from "../../../lib/api/records";
import { appointmentWhen } from "../../../lib/booking-text";
import { getConfig } from "../../../lib/config";
import { CONSENT_NOTICE, NO_CONSENT } from "../../../lib/recordings";
import { withSession } from "../../../lib/session";
import { setPatientConsentAction } from "../actions";
import styles from "./consent.module.css";

export const dynamic = "force-dynamic";

export default async function Page() {
  const { APP_TIME_ZONE: timeZone } = getConfig();
  // The patient id comes from the session only. null means the page could not be loaded.
  const rows = await withSession("patient", async (session) => {
    try {
      const [appointments, consents] = await Promise.all([
        listAppointments(session.token, session.patientId),
        getConsents(session.token, session.patientId),
      ]);
      return appointments
        .filter((appointment) => appointment.status === "booked")
        .sort((a, b) => Date.parse(b.start_time) - Date.parse(a.start_time))
        .map((appointment) => ({
          slotId: appointment.slot_id,
          ...appointmentWhen(appointment.start_time, appointment.end_time, timeZone),
          consent: consents[appointment.slot_id] ?? NO_CONSENT,
        }));
    } catch (error) {
      if (error instanceof ApiError && error.kind !== "unauthorized") return null;
      throw error; // a 401 goes to /login
    }
  });

  return (
    <section className={styles.card} aria-labelledby="consent-title">
      <h1 id="consent-title">הסכמה להקלטה</h1>
      <p className={styles.hint}>פגישה מוקלטת ומסוכמת רק כששני הצדדים מסכימים.</p>
      <p className={styles.hint}>{CONSENT_NOTICE}</p>
      {rows === null ? (
        <Alert tone="danger">לא הצלחנו לטעון את ההסכמה. נסו שוב בעוד רגע.</Alert>
      ) : rows.length === 0 ? (
        <EmptyState art>אין לך פגישות שנקבעו.</EmptyState>
      ) : (
        <ul className={styles.list}>
          {rows.map((row) => (
            <li key={row.slotId} className={styles.item}>
              <h2 className={styles.when}>
                {row.day}, <bdi dir="ltr">{row.range}</bdi>
              </h2>
              <ConsentControl
                mine={row.consent.patient}
                other={row.consent.therapist}
                otherName="הסכמת המטפל/ת"
                locked={row.consent.locked}
                when={`${row.day}, ${row.range}`}
                action={setPatientConsentAction.bind(null, row.slotId)}
              />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
