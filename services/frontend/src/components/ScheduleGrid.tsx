// The therapist's schedule as a grid: an hour axis and one column per day (one for a day view, five for a
// week). A server component. Patient names are shown here and never logged.
import Link from "next/link";
import type { CSSProperties, ReactNode } from "react";

import { dayMonth, weekdayName } from "../lib/booking-text";
import { type GridCell, type GridDay, type OffGridAppointment, OPEN_LABEL, SCHEDULED_LABEL } from "../lib/grid";
import { GRID_HOURS, LAST_HOUR } from "../lib/week";
import { Badge } from "./Badge";
import styles from "./ScheduleGrid.module.css";

const EMPTY_NAME = "אין פגישה ואין שעה פתוחה";
const NOTHING_IN_DAY = "אין פגישות או שעות פתוחות";

type Props = {
  days: GridDay[];
  caption: string;
  /** For the availability editor: a control under a cell's content. */
  renderAction?: (day: GridDay, cell: GridCell) => ReactNode;
};

const clock = (hour: number) => `${String(hour).padStart(2, "0")}:00`;

/** Day, date, time range and state; an appointment also names the patient. */
export function gridCellName(day: Pick<GridDay, "date">, cell: GridCell): string {
  const when = `${weekdayName(day.date)}, ${dayMonth(day.date)}, ${cell.startText} עד ${cell.endText}`;
  if (cell.state === "booked") return `${when}, ${SCHEDULED_LABEL}${cell.past ? ", עבר" : ""}, ${cell.name}`;
  return `${when}, ${cell.state === "open" ? OPEN_LABEL : EMPTY_NAME}`;
}

function Time({ cell }: { cell: GridCell }) {
  return (
    <bdi dir="ltr" className={styles.time}>
      {`${cell.startText}–${cell.endText}`}
    </bdi>
  );
}

function CellContent({ day, cell }: { day: GridDay; cell: GridCell }) {
  const name = gridCellName(day, cell);
  if (cell.state === "empty") return <span className="visually-hidden">{name}</span>;

  const visible = (
    <>
      <Time cell={cell} />
      {cell.state === "booked" ? (
        <>
          <bdi className={styles.name}>{cell.name}</bdi>
          <Badge>{SCHEDULED_LABEL}</Badge>
        </>
      ) : (
        <span className={styles.openText}>{OPEN_LABEL}</span>
      )}
    </>
  );
  const className = `${styles.box} ${styles[cell.state]} ${cell.past ? styles.past : ""}`;
  if (cell.patientId) {
    return (
      <Link className={className} href={`/therapist/patients/${encodeURIComponent(cell.patientId)}`} aria-label={name}>
        {visible}
      </Link>
    );
  }
  return (
    <div className={className}>
      <span className="visually-hidden">{name}</span>
      <span aria-hidden="true" className={styles.content}>
        {visible}
      </span>
    </div>
  );
}

export function ScheduleGrid({ days, caption, renderAction }: Props) {
  return (
    <>
      <section
        aria-label={caption}
        className={`${styles.grid} ${days.length === 1 ? styles.single : ""}`}
        style={{ "--days": days.length, "--hours": GRID_HOURS.length } as CSSProperties}
      >
        <div className={styles.axis} aria-hidden="true">
          <span />
          {GRID_HOURS.map((hour) => (
            <bdi dir="ltr" key={hour} className={styles.hour}>
              {clock(hour)}
            </bdi>
          ))}
          <bdi dir="ltr" className={styles.hour}>
            {clock(LAST_HOUR + 1)}
          </bdi>
        </div>
        {days.map((day) => (
          <section key={day.date} className={styles.day} aria-labelledby={`grid-${day.date}`}>
            <h2 id={`grid-${day.date}`} className={styles.dayHead}>
              <span>{weekdayName(day.date)}</span>
              <span className={styles.date}>{dayMonth(day.date)}</span>
            </h2>
            <ul className={styles.cells}>
              {day.cells.map((cell) => (
                <li key={cell.hour} className={cell.state === "empty" ? styles.emptyCell : styles.cell} data-state={cell.state}>
                  <CellContent day={day} cell={cell} />
                  {renderAction?.(day, cell)}
                </li>
              ))}
            </ul>
            {/* Only a narrow screen needs this: there the empty hours are not drawn. */}
            {day.cells.every((cell) => cell.state === "empty") && <p className={styles.nothing}>{NOTHING_IN_DAY}</p>}
          </section>
        ))}
      </section>
      <div className={styles.legend}>
        <p id="schedule-legend" className={styles.legendTitle}>מקרא</p>
        <ul aria-labelledby="schedule-legend">
          <li>
            <span className={`${styles.swatch} ${styles.booked}`} aria-hidden="true" />
            פגישה ({SCHEDULED_LABEL})
          </li>
          <li>
            <span className={`${styles.swatch} ${styles.open}`} aria-hidden="true" />
            {OPEN_LABEL}
          </li>
          <li>
            <span className={`${styles.swatch} ${styles.blank}`} aria-hidden="true" />
            {EMPTY_NAME}
          </li>
        </ul>
      </div>
    </>
  );
}

/** The week's appointments the grid has no cell for. Nothing at all when there are none. */
export function OffGridNote({ appointments }: { appointments: OffGridAppointment[] }) {
  if (appointments.length === 0) return null;
  return (
    <section className={styles.offGrid} aria-labelledby="off-grid-title">
      <h2 id="off-grid-title" className={styles.offGridTitle}>פגישות מחוץ לשעות הטבלה</h2>
      <ul>
        {appointments.map((item) => (
          <li key={item.slotId}>
            <span>{`${weekdayName(item.date)}, ${dayMonth(item.date)}`}</span>
            <bdi dir="ltr" className={styles.time}>
              {`${item.startText}–${item.endText}`}
            </bdi>
            <bdi className={styles.offGridName}>{item.name}</bdi>
          </li>
        ))}
      </ul>
    </section>
  );
}
