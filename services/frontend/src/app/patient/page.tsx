import Link from "next/link";

import { GoogleCalendarIconLink } from "../../components/CalendarLinks";
import { EmptyState } from "../../components/EmptyState";
import { Greeting } from "../../components/Greeting";
import buttonStyles from "../../components/Button.module.css";
import { listAppointments } from "../../lib/api/appointments";
import { appointmentWhen } from "../../lib/booking-text";
import { getConfig } from "../../lib/config";
import { withSession } from "../../lib/session";
import { upcoming } from "../../lib/upcoming";
import styles from "./appointments.module.css";
import { CancelControl } from "./UpcomingAppointments";

export const dynamic = "force-dynamic";

export default async function PatientHome() {
  const timeZone = getConfig().APP_TIME_ZONE;
  const { session, appointments } = await withSession("patient", async (session) => ({
    session,
    appointments: upcoming(await listAppointments(session.token, session.patientId), new Date()),
  }));

  const bookNew = (
    <Link href="/patient/booking" className={`${buttonStyles.button} ${buttonStyles.primary} ${styles.bookLink}`}>
      קביעת תור חדש
    </Link>
  );

  return (
    <>
      <Greeting displayName={session.displayName} previousLoginAt={session.previousLoginAt} timeZone={timeZone} />
      <h2 className={styles.title}>התורים הקרובים שלי</h2>
      {appointments.length === 0 ? (
        <EmptyState action={bookNew}>אין לך תורים קרובים.</EmptyState>
      ) : (
        <>
          <ul className={styles.list}>
            {appointments.map((appointment) => {
              const when = appointmentWhen(appointment.start_time, appointment.end_time, timeZone);
              const label = `${when.day}, ${when.range}`;
              return (
                <li key={appointment.slot_id} className={styles.item}>
                  <div className={styles.row}>
                    <div className={styles.when}>
                      <span className={styles.day}>{when.day}</span>
                      <span className={styles.range}>
                        <bdi dir="ltr">{when.range}</bdi>
                      </span>
                    </div>
                    <div className={styles.iconTools}>
                      <GoogleCalendarIconLink
                        when={label}
                        event={{
                          slotId: appointment.slot_id,
                          startIso: appointment.start_time,
                          endIso: appointment.end_time,
                          therapistName: session.therapistName,
                        }}
                      />
                      <CancelControl slotId={appointment.slot_id} when={label} iconOnly />
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
          <div className={styles.bookNew}>{bookNew}</div>
        </>
      )}
    </>
  );
}
