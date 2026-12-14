"use client";

import Link from "next/link";
import { useState } from "react";

import styles from "./home.module.css";
import type { MissingSummariesData } from "./missing-summaries-data";

/** Where an item goes: the patient's new-summary page, for that one meeting. */
export const tasksHref = (patientId: string, slotId: string) => `/therapist/patients/${patientId}/new?appointment=${encodeURIComponent(slotId)}`;

/** The badge shows at most this many. */
const BADGE_MAX = 99;

/**
 * "משימות": closed until opened, with the number of open tasks (past meetings without a summary) in a small badge.
 * An item opens the new-summary page of that meeting. Nothing is sent to the assistant from here. With no tasks nothing is shown.
 * Whether it is open is only this component's state.
 */
export function TasksCard({ items }: MissingSummariesData) {
  const [open, setOpen] = useState(false);
  if (items.length === 0) return null;
  const count = items.length > BADGE_MAX ? `${BADGE_MAX}+` : String(items.length);
  return (
    <section className={styles.tasks} aria-labelledby="tasks-title">
      <h2 id="tasks-title" className={styles.tasksHeading}>
        <button type="button" className={styles.tasksToggle} aria-expanded={open} aria-controls="tasks-list" onClick={() => setOpen((was) => !was)}>
          <span>משימות</span>
          <span className={styles.tasksBadge} aria-hidden="true">
            {count}
          </span>
          <span className="visually-hidden">{`(${items.length} פתוחות)`}</span>
          <svg className={styles.tasksChevron} width="20" height="20" viewBox="0 0 20 20" fill="none" aria-hidden="true" focusable="false">
            <path d="M5 8l5 5 5-5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </button>
      </h2>
      <ul id="tasks-list" className={styles.tasksList} hidden={!open} aria-label="פגישות ללא סיכום">
        {items.map((item, at) => (
          <li key={at}>
            <Link href={tasksHref(item.patientId, item.slotId)} className={styles.tasksItem}>
              <bdi>{item.name}</bdi>
              <span className={styles.tasksWhen}>
                <bdi>{item.when}</bdi>
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
