// The therapist's week as a grid: this week and later ones, never earlier. Patient names are never logged.
import Link from "next/link";

import { Alert } from "../../../components/Alert";
import { Button } from "../../../components/Button";
import { EmptyState } from "../../../components/EmptyState";
import { OffGridNote, ScheduleGrid } from "../../../components/ScheduleGrid";
import { listSlots } from "../../../lib/api/appointments";
import { ApiError } from "../../../lib/api/client";
import { listPatients } from "../../../lib/api/records";
import { weekRangeText } from "../../../lib/booking-text";
import { getConfig } from "../../../lib/config";
import { buildScheduleGrid, fullWeekDates, offGridAppointments } from "../../../lib/grid";
import { withSession } from "../../../lib/session";
import { addDays, FULL_WEEKDAYS, parseWeekOffset, weekRange, weekStart, zonedParts } from "../../../lib/week";
import styles from "./schedule.module.css";

export const dynamic = "force-dynamic";

const href = (offset: number) => (offset === 0 ? "/therapist/schedule" : `/therapist/schedule?week=${offset}`);

export default async function Page({ searchParams }: { searchParams: Promise<{ week?: string | string[] }> }) {
  const offset = parseWeekOffset((await searchParams).week);
  const { APP_TIME_ZONE: timeZone } = getConfig();
  const now = new Date();
  const startDate = weekStart(now, timeZone, offset);
  // Today in the clinic zone, computed on the server only: the markup carries it, so nothing differs on hydration.
  const today = zonedParts(now.toISOString(), timeZone)!.date;

  // null means the week could not be loaded.
  const week = await withSession("therapist", async (session) => {
    try {
      const [slots, patients] = await Promise.all([
        listSlots(session.token, weekRange(startDate, timeZone)),
        listPatients(session.token),
      ]);
      return {
        days: buildScheduleGrid({ dates: fullWeekDates(startDate), timeZone, now, slots, patients, weekdays: FULL_WEEKDAYS }),
        offGrid: offGridAppointments({ startDate, timeZone, slots, patients, weekdays: FULL_WEEKDAYS }),
      };
    } catch (error) {
      if (error instanceof ApiError && error.kind !== "unauthorized") return null;
      throw error; // a 401 goes to /login
    }
  });

  return (
    <section className={styles.card} aria-labelledby="schedule-title">
      <header className={styles.head}>
        <div>
          <h1 id="schedule-title">לוח עבודה שבועי</h1>
          <p className={styles.range}>{weekRangeText(startDate, addDays(startDate, 6))}</p>
        </div>
        <nav className={styles.weekNav} aria-label="מעבר בין שבועות">
          {offset > 0 ? (
            <Link className={styles.navLink} href={href(offset - 1)}>
              <span aria-hidden="true">→ </span>השבוע הקודם
            </Link>
          ) : (
            <Button variant="secondary" disabled aria-label="השבוע הקודם (אין שבועות לפני השבוע הנוכחי)">
              <span aria-hidden="true">→ </span>השבוע הקודם
            </Button>
          )}
          <Link className={styles.navLink} href={href(offset + 1)}>
            השבוע הבא<span aria-hidden="true"> ←</span>
          </Link>
        </nav>
      </header>
      {week === null ? (
        <Alert tone="danger">לא הצלחנו לטעון את לוח העבודה השבועי. נסו שוב בעוד רגע.</Alert>
      ) : (
        <>
          {week.offGrid.length === 0 && !week.days.some((day) => day.cells.some((cell) => cell.state === "booked")) && (
            <div className={styles.noAppointments}>
              <EmptyState>אין פגישות מתוכננות בשבוע זה</EmptyState>
            </div>
          )}
          <ScheduleGrid days={week.days} today={today} caption={`לוח השבוע, ${weekRangeText(startDate, addDays(startDate, 6))}`} />
          <OffGridNote appointments={week.offGrid} />
        </>
      )}
    </section>
  );
}
