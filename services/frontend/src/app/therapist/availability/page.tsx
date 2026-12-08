// The therapist opens, hides and cancels hours on the same week grid as the schedule. This week and later.
import Link from "next/link";

import { Alert } from "../../../components/Alert";
import { Button } from "../../../components/Button";
import { listSlots } from "../../../lib/api/appointments";
import { ApiError } from "../../../lib/api/client";
import { listPatients } from "../../../lib/api/records";
import { weekRangeText } from "../../../lib/booking-text";
import { getConfig } from "../../../lib/config";
import { buildScheduleGrid, weekDates } from "../../../lib/grid";
import { withSession } from "../../../lib/session";
import { addDays, parseWeekOffset, weekRange, weekStart } from "../../../lib/week";
import styles from "../schedule/schedule.module.css";
import { AvailabilityEditor } from "./AvailabilityEditor";

export const dynamic = "force-dynamic";

const href = (offset: number) => (offset === 0 ? "/therapist/availability" : `/therapist/availability?week=${offset}`);

export default async function Page({ searchParams }: { searchParams: Promise<{ week?: string | string[] }> }) {
  const offset = parseWeekOffset((await searchParams).week);
  const { APP_TIME_ZONE: timeZone } = getConfig();
  const now = new Date();
  const startDate = weekStart(now, timeZone, offset);
  const range = weekRangeText(startDate, addDays(startDate, 6));

  // null means the week could not be loaded.
  const days = await withSession("therapist", async (session) => {
    try {
      const [slots, patients] = await Promise.all([
        listSlots(session.token, weekRange(startDate, timeZone)),
        listPatients(session.token),
      ]);
      return buildScheduleGrid({ dates: weekDates(startDate), timeZone, now, slots, patients });
    } catch (error) {
      if (error instanceof ApiError && error.kind !== "unauthorized") return null;
      throw error; // a 401 goes to /login
    }
  });

  return (
    <section className={styles.card} aria-labelledby="availability-title">
      <header className={styles.head}>
        <div>
          <h1 id="availability-title">עריכת זמינות</h1>
          <p className={styles.range}>{range}</p>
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
      {days === null ? (
        <Alert tone="danger">לא הצלחנו לטעון את השעות. נסו שוב בעוד רגע.</Alert>
      ) : (
        <AvailabilityEditor key={startDate} days={days} week={offset} caption={`עריכת זמינות, ${range}`} />
      )}
    </section>
  );
}
