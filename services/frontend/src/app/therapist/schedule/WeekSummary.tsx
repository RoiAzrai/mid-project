import { Badge } from "../../../components/Badge";
import { EmptyState } from "../../../components/EmptyState";
import { dayMonth, weekdayName } from "../../../lib/booking-text";
import { SCHEDULED_LABEL, type ScheduleDay } from "../../../lib/schedule";
import styles from "./schedule.module.css";

export function WeekSummary({ days }: { days: ScheduleDay[] }) {
  if (days.length === 0) return <EmptyState>אין פגישות מתוכננות בשבוע זה</EmptyState>;
  return (
    <>
      {days.map((day) => (
        <section key={day.date} className={styles.day}>
          <h2 className={styles.dayHead}>{`${weekdayName(day.date)}, ${dayMonth(day.date)}`}</h2>
          <ul className={styles.list}>
            {day.rows.map((row) => (
              <li key={row.id} className={styles.row}>
                <bdi dir="ltr" className={styles.time}>
                  {row.time}
                </bdi>
                <bdi className={styles.name}>{row.name}</bdi>
                <Badge>{SCHEDULED_LABEL}</Badge>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </>
  );
}
