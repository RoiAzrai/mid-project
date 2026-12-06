import Link from "next/link";

import { Button } from "../../../components/Button";
import { listAppointments, listOpenSlots } from "../../../lib/api/appointments";
import { weekRangeText } from "../../../lib/booking-text";
import { getConfig } from "../../../lib/config";
import { withSession } from "../../../lib/session";
import { buildWeek, parseWeekOffset, weekRange, weekStart } from "../../../lib/week";
import styles from "./booking.module.css";
import { BookingScreen } from "./BookingScreen";

export default async function Page({ searchParams }: { searchParams: Promise<{ week?: string | string[] }> }) {
  const offset = parseWeekOffset((await searchParams).week);
  const { APP_TIME_ZONE: timeZone } = getConfig();
  const now = new Date();
  const startDate = weekStart(now, timeZone, offset);

  // The patient id comes from the session only. The service also takes it from the token.
  const { open, mine, therapistName } = await withSession("patient", async (session) => {
    const [open, mine] = await Promise.all([
      listOpenSlots(session.token, weekRange(startDate, timeZone)),
      listAppointments(session.token, session.patientId),
    ]);
    return { open, mine, therapistName: session.therapistName ?? null };
  });

  const week = buildWeek({ startDate, timeZone, now, open, mine });
  const range = weekRangeText(week.startDate, week.endDate);

  return (
    <section className={styles.card} aria-labelledby="booking-title">
      <header className={styles.head}>
        <div>
          <h1 id="booking-title">קביעת תור</h1>
          <p className={styles.range}>{range}</p>
          <p className={styles.hint}>כל פגישה נמשכת 50 דקות</p>
        </div>
        <nav className={styles.weekNav} aria-label="מעבר בין שבועות">
          {offset > 0 ? (
            <Link className={styles.navLink} href={offset === 1 ? "/patient/booking" : `/patient/booking?week=${offset - 1}`}>
              <span aria-hidden="true">→ </span>השבוע הקודם
            </Link>
          ) : (
            <Button variant="secondary" disabled aria-label="השבוע הקודם (אין שבועות לפני השבוע הנוכחי)">
              <span aria-hidden="true">→ </span>השבוע הקודם
            </Button>
          )}
          <Link className={styles.navLink} href={`/patient/booking?week=${offset + 1}`}>
            השבוע הבא<span aria-hidden="true"> ←</span>
          </Link>
        </nav>
      </header>
      <BookingScreen key={week.startDate} week={week} caption={`שעות פנויות לשבוע ${range}`} timeZone={timeZone} therapistName={therapistName} />
    </section>
  );
}
