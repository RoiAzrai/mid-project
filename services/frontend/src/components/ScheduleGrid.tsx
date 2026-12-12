// The therapist's schedule as a grid: an hour axis and one column per day (one for a day view, five for a
// week). A server component. Patient names are shown here and never logged.
import Link from "next/link";
import type { CSSProperties, ReactNode } from "react";

import { dayMonth, weekdayName } from "../lib/booking-text";
import { type GridCell, type GridDay, type OffGridAppointment, OPEN_LABEL, SCHEDULED_LABEL } from "../lib/grid";
import { GRID_HOURS, LAST_HOUR } from "../lib/week";
import styles from "./ScheduleGrid.module.css";

const EMPTY_NAME = "אין פגישה ואין שעה פתוחה";
const NOTHING_IN_DAY = "אין פגישות או שעות פתוחות";
const HIDDEN_LABEL = "מוסתר";

type Props = {
  days: GridDay[];
  caption: string;
  /** The date (YYYY-MM-DD, in the clinic zone) to mark as today. Given by the server, so the markup never differs on hydration. */
  today?: string;
  /** For the availability editor: a control under a cell's content. With it, hidden slots are drawn too. */
  renderAction?: (day: GridDay, cell: GridCell) => ReactNode;
};

const clock = (hour: number) => `${String(hour).padStart(2, "0")}:00`;

/** Day, date, time range and state; an appointment also names the patient. */
export function gridCellName(day: Pick<GridDay, "date">, cell: GridCell, editing = false): string {
  const when = `${weekdayName(day.date)}, ${dayMonth(day.date)}, ${cell.startText} עד ${cell.endText}`;
  if (editing && cell.hidden) return `${when}, ${HIDDEN_LABEL}`;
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

/** What a cell shows: only the editor tells a hidden slot from an empty hour. */
const lookOf = (cell: GridCell, editing: boolean) => (editing && cell.hidden ? "hidden" : cell.state);

function CellContent({ day, cell, editing }: { day: GridDay; cell: GridCell; editing: boolean }) {
  const name = gridCellName(day, cell, editing);
  const look = lookOf(cell, editing);
  if (look === "empty") return <span className="visually-hidden">{name}</span>;

  const visible = (
    <>
      <Time cell={cell} />
      {cell.state === "booked" ? (
        <bdi className={styles.name}>{cell.name}</bdi>
      ) : (
        <span className={styles.openText}>{look === "hidden" ? HIDDEN_LABEL : OPEN_LABEL}</span>
      )}
    </>
  );
  const className = `${styles.box} ${styles[look]} ${cell.past ? styles.past : ""}`;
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

export function ScheduleGrid({ days, caption, today, renderAction }: Props) {
  const editing = renderAction !== undefined;
  const columns = days.map((day) => ({
    day,
    cells: day.cells.map((cell) => {
      const action = renderAction?.(day, cell);
      const look = lookOf(cell, editing);
      return { cell, action, look, drawn: look !== "empty" || Boolean(action) };
    }),
  }));
  return (
    <>
      <div className={styles.frame}>
      <section
        aria-label={caption}
        className={`${styles.grid} ${days.length === 1 ? styles.single : ""} ${days.length > 5 ? styles.seven : ""}`}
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
        {columns.map(({ day, cells }) => (
          <section
            key={day.date}
            className={`${styles.day} ${day.date === today ? styles.today : ""}`}
            aria-labelledby={`grid-${day.date}`}
          >
            <h2 id={`grid-${day.date}`} className={styles.dayHead} aria-current={day.date === today ? "date" : undefined}>
              <span className={styles.dayName}>{weekdayName(day.date)}</span>
              <span className={styles.date}>
                {dayMonth(day.date)}
                {day.date === today && <span className={styles.dot} aria-hidden="true" />}
              </span>
            </h2>
            <ul className={styles.cells}>
              {cells.map(({ cell, action, look, drawn }) => (
                <li key={cell.hour} className={drawn ? styles.cell : styles.emptyCell} data-state={look}>
                  <CellContent day={day} cell={cell} editing={editing} />
                  {action}
                </li>
              ))}
            </ul>
            {/* Only a narrow screen needs this: there the empty hours are not drawn. */}
            {cells.every(({ drawn }) => !drawn) && <p className={styles.nothing}>{NOTHING_IN_DAY}</p>}
          </section>
        ))}
      </section>
      </div>
      <div className={styles.legend}>
        <p id="schedule-legend" className={styles.legendTitle}>מקרא</p>
        <ul aria-labelledby="schedule-legend">
          <li>
            <span className={`${styles.swatch} ${styles.booked}`} aria-hidden="true" />
            פגישה
          </li>
          <li>
            <span className={`${styles.swatch} ${styles.open}`} aria-hidden="true" />
            {OPEN_LABEL}
          </li>
          {editing && (
            <li>
              <span className={`${styles.swatch} ${styles.hidden}`} aria-hidden="true" />
              {HIDDEN_LABEL}
            </li>
          )}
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
