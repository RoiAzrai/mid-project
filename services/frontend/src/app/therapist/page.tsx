// The therapist's home: who and when (greeting, next appointment), the assistant, then today's grid, closed
// until opened. Patient names are never logged.
import Link from "next/link";
import { Fragment } from "react";

import { Alert } from "../../components/Alert";
import { Greeting } from "../../components/Greeting";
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
import { AskAssistant } from "./AskAssistant";
import styles from "./home.module.css";
import { loadMissingSummaries } from "./missing-summaries-data";
import { loadNextSession } from "./next-session-data";
import { TasksCard } from "./TasksCard";
import { NextSessionCard } from "./NextSessionCard";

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
  const { session, day, next, missing } = await withSession("therapist", async (session) => {
    try {
      // From today 00:00 to tomorrow 00:00 in the zone.
      const range = { from: weekRange(date, timeZone).from, to: weekRange(addDays(date, 1), timeZone).from };
      const [slots, patients] = await Promise.all([listSlots(session.token, range), listPatients(session.token)]);
      const input = { timeZone, slots, patients };
      return {
        session,
        next: await loadNextSession(session.token, patients, now, timeZone),
        missing: await loadMissingSummaries(session.token, patients, now, timeZone),
        day: {
          appointments: todayPatients({ date, ...input }),
          grid: buildScheduleGrid({ dates: [date], now, ...input }),
          offGrid: offGridAppointments({ startDate: date, ...input }).filter((item) => item.date === date),
        },
      };
    } catch (error) {
      if (error instanceof ApiError && error.kind !== "unauthorized") return { session, day: null, next: null, missing: null };
      throw error; // a 401 goes to /login
    }
  });

  const working = isWorkingDay(date);
  const bounds = day && dayBounds(day.appointments);

  return (
    <>
      {/* The reminder card stands at the top of this screen (reminder.module.css). */}
      <span hidden data-reminder-top />
      <Greeting displayName={session.displayName} previousLoginAt={session.previousLoginAt} timeZone={timeZone}>
        {day && (
          <p className={styles.bounds}>
            {bounds ? isolateTimes(boundsText(bounds)) : working ? "אין פגישות מתוכננות היום" : "אין פגישות היום"}
            {!working && (
              <>
                {" "}
                <Link href="/therapist/schedule">ללוח עבודה שבועי</Link>
              </>
            )}
          </p>
        )}
      </Greeting>

      {next && <NextSessionCard {...next} />}
      <AskAssistant key={session.therapistId} owner={session.therapistId} />
      {missing && <TasksCard {...missing} />}

      {day === null ? (
        <Alert tone="danger">לא הצלחנו לטעון את פגישות היום. נסו שוב בעוד רגע.</Alert>
      ) : working ? (
        <details className={styles.card}>
          <summary className={styles.todayTitle}>לוח היום</summary>
          <ScheduleGrid days={day.grid} caption="לוח היום" />
          <OffGridNote appointments={day.offGrid} />
        </details>
      ) : (
        <OffGridNote appointments={day.offGrid} />
      )}
    </>
  );
}
