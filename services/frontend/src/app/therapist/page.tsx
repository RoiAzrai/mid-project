// The therapist's home: today's appointments as a one-column grid and a list. Patient names are never logged.
import Link from "next/link";
import { Fragment } from "react";

import { Alert } from "../../components/Alert";
import { Greeting } from "../../components/Greeting";
import { Panel } from "../../components/Panel";
import { OffGridNote, ScheduleGrid } from "../../components/ScheduleGrid";
import { listSlots } from "../../lib/api/appointments";
import { ApiError } from "../../lib/api/client";
import { listPatients } from "../../lib/api/records";
import { getConfig } from "../../lib/config";
import {
  boundsText,
  buildScheduleGrid,
  dayBounds,
  isWorkingDay,
  offGridAppointments,
  todayPatients,
} from "../../lib/grid";
import { withSession } from "../../lib/session";
import { addDays, weekRange, zonedParts } from "../../lib/week";
import styles from "./home.module.css";

export const dynamic = "force-dynamic";

/** The times of the sentence are isolated left-to-right runs inside the Hebrew. */
const isolateTimes = (text: string) =>
  text.split(/(\d{2}:\d{2})/).map((part, index) => (
    <Fragment key={index}>{index % 2 ? <bdi dir="ltr">{part}</bdi> : part}</Fragment>
  ));

export default async function TherapistHome() {
  const { APP_TIME_ZONE: timeZone } = getConfig();
  const now = new Date();
  const date = zonedParts(now.toISOString(), timeZone)!.date;

  // day is null when it could not be loaded.
  const { session, day } = await withSession("therapist", async (session) => {
    try {
      // From today 00:00 to tomorrow 00:00 in the zone.
      const range = { from: weekRange(date, timeZone).from, to: weekRange(addDays(date, 1), timeZone).from };
      const [slots, patients] = await Promise.all([listSlots(session.token, range), listPatients(session.token)]);
      const input = { timeZone, slots, patients };
      return {
        session,
        day: {
          appointments: todayPatients({ date, ...input }),
          grid: buildScheduleGrid({ dates: [date], now, ...input }),
          offGrid: offGridAppointments({ startDate: date, ...input }).filter((item) => item.date === date),
        },
      };
    } catch (error) {
      if (error instanceof ApiError && error.kind !== "unauthorized") return { session, day: null };
      throw error; // a 401 goes to /login
    }
  });

  const working = isWorkingDay(date);
  const bounds = day && dayBounds(day.appointments);

  return (
    <>
      <Greeting displayName={session.displayName} previousLoginAt={session.previousLoginAt} timeZone={timeZone} />

      {day === null ? (
        <Alert tone="danger">לא הצלחנו לטעון את פגישות היום. נסו שוב בעוד רגע.</Alert>
      ) : (
        <>
          {bounds ? (
            <p className={styles.bounds}>{isolateTimes(boundsText(bounds))}</p>
          ) : (
            <p className={styles.bounds}>{working ? "אין פגישות מתוכננות היום" : "אין פגישות היום"}</p>
          )}

          {working ? (
            <div className={styles.card}>
              <ScheduleGrid days={day.grid} caption="לוח היום" />
              <OffGridNote appointments={day.offGrid} />
            </div>
          ) : (
            <>
              <OffGridNote appointments={day.offGrid} />
              <p>
                <Link href="/therapist/schedule">לסיכום השבוע</Link>
              </p>
            </>
          )}

          {day.appointments.length > 0 && (
            <section className={styles.patients} aria-labelledby="today-patients">
              <h2 id="today-patients">המטופלים של היום</h2>
              <ul>
                {day.appointments.map((item) => (
                  <li key={item.slotId}>
                    <bdi dir="ltr" className={styles.time}>
                      {`${item.startText}–${item.endText}`}
                    </bdi>
                    {item.patientId ? (
                      <Link href={`/therapist/patients/${encodeURIComponent(item.patientId)}`}>
                        <bdi>{item.name}</bdi>
                      </Link>
                    ) : (
                      <bdi>{item.name}</bdi>
                    )}
                  </li>
                ))}
              </ul>
            </section>
          )}
        </>
      )}

      <Panel className={styles.assistant} aria-labelledby="assistant-title">
        <h2 id="assistant-title">העוזר האישי</h2>
        <p>
          <Link href="/therapist/assistant">לשיחה עם העוזר</Link>
        </p>
      </Panel>
    </>
  );
}
