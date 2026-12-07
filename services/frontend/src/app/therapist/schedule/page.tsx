// The therapist's weekly summary: this week and later ones, never earlier. Patient names are never logged.
import Link from "next/link";

import { Alert } from "../../../components/Alert";
import { Button } from "../../../components/Button";
import { listSlots } from "../../../lib/api/appointments";
import { ApiError } from "../../../lib/api/client";
import { listPatients } from "../../../lib/api/records";
import { weekRangeText } from "../../../lib/booking-text";
import { getConfig } from "../../../lib/config";
import { buildSchedule, type ScheduleDay } from "../../../lib/schedule";
import { withSession } from "../../../lib/session";
import { addDays, parseWeekOffset, weekRange, weekStart } from "../../../lib/week";
import styles from "./schedule.module.css";
import { WeekSummary } from "./WeekSummary";

export const dynamic = "force-dynamic";

const href = (offset: number) => (offset === 0 ? "/therapist/schedule" : `/therapist/schedule?week=${offset}`);

export default async function Page({ searchParams }: { searchParams: Promise<{ week?: string | string[] }> }) {
  const offset = parseWeekOffset((await searchParams).week);
  const { APP_TIME_ZONE: timeZone } = getConfig();
  const startDate = weekStart(new Date(), timeZone, offset);

  // null means the week could not be loaded.
  const days = await withSession("therapist", async (session): Promise<ScheduleDay[] | null> => {
    try {
      const [slots, patients] = await Promise.all([
        listSlots(session.token, weekRange(startDate, timeZone)),
        listPatients(session.token),
      ]);
      return buildSchedule({ startDate, timeZone, slots, patients });
    } catch (error) {
      if (error instanceof ApiError && error.kind !== "unauthorized") return null;
      throw error; // a 401 goes to /login
    }
  });

  return (
    <section className={styles.card} aria-labelledby="schedule-title">
      <header className={styles.head}>
        <div>
          <h1 id="schedule-title">סיכום שבוע</h1>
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
      {days === null ? <Alert tone="danger">לא הצלחנו לטעון את סיכום השבוע. נסו שוב בעוד רגע.</Alert> : <WeekSummary days={days} />}
    </section>
  );
}
