import { cellName, dayMonth, dayStatus, dayStatusText, listedCells, weekdayName } from "../../../lib/booking-text";
import type { Cell, Day, Week } from "../../../lib/week";
import styles from "./booking.module.css";

type Props = {
  week: Week;
  caption: string;
  selectedIso: string | null;
  busy: boolean;
  onPick: (day: Day, cell: Cell) => void;
};

/** A time button shows only the start. The accessible name has the day, date, range and state. */
function TimeButton({ day, cell, selectedIso, busy, onPick }: { day: Day; cell: Cell } & Pick<Props, "selectedIso" | "busy" | "onPick">) {
  const free = cell.state === "free";
  const selected = free && cell.startIso === selectedIso;
  return (
    <button
      type="button"
      className={`${styles.time} ${free ? styles.free : styles.mine} ${selected ? styles.selected : ""}`}
      disabled={!free || busy}
      aria-label={cellName(day, cell)}
      aria-pressed={free ? selected : undefined}
      onClick={() => onPick(day, cell)}
    >
      {/* An isolated left-to-right run, so "09:00 ✓" is not reordered by the RTL page. */}
      <span className="ltr">
        {cell.startText}
        {cell.state === "mine" && " ✓"}
      </span>
    </button>
  );
}

function DayColumn({ day, ...rest }: { day: Day } & Pick<Props, "selectedIso" | "busy" | "onPick">) {
  const status = dayStatus(day);
  const cells = listedCells(day);
  return (
    <section aria-labelledby={`day-${day.date}`} className={styles.day}>
      <h2 id={`day-${day.date}`} className={styles.dayHead}>
        <span className={styles.dayName}>{weekdayName(day.date)}</span>
        <span className={styles.date}>{dayMonth(day.date)}</span>
        <span className={`${styles.badge} ${styles[`badge-${status}`]}`}>{dayStatusText(status)}</span>
      </h2>
      {!day.active ? (
        <p className={styles.closed}>אין תורים</p>
      ) : cells.length === 0 ? (
        <p className={styles.none}>אין שעות פנויות</p>
      ) : (
        <ul className={styles.times}>
          {cells.map((cell) => (
            <li key={cell.hour}>
              <TimeButton day={day} cell={cell} {...rest} />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** Seven columns, Sunday on the right in RTL; stacked sections on a narrow screen (CSS only). */
export function WeekGrid({ week, caption, ...rest }: Props) {
  return (
    <>
      <section aria-label={caption} className={styles.week}>
        {week.days.map((day) => (
          <DayColumn key={day.date} day={day} {...rest} />
        ))}
      </section>
      <ul className={styles.legend} aria-label="מקרא">
        <li>
          <span className={`${styles.swatch} ${styles.free}`} aria-hidden="true">
            08:00
          </span>
          שעה פנויה
        </li>
        <li>
          <span className={`${styles.swatch} ${styles.mine}`} aria-hidden="true">
            09:00 ✓
          </span>
          התור שלי
        </li>
        <li>שעה שלא מופיעה אינה זמינה</li>
      </ul>
    </>
  );
}
