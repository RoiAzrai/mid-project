"use client";

import Link from "next/link";
import { CollapsibleCard } from "../../components/CollapsibleCard";
import styles from "../../components/CollapsibleCard.module.css";
import type { MissingSummariesData } from "./missing-summaries-data";

/** Where an item goes: the patient's new-summary page, for that one meeting. */
export const tasksHref = (patientId: string, slotId: string) => `/therapist/patients/${patientId}/new?appointment=${encodeURIComponent(slotId)}`;

/**
 * "משימות": the past meetings without a summary. An item opens the new-summary page of that meeting. Nothing is sent
 * to the assistant from here. With no tasks nothing is shown.
 */
export function TasksCard({ items }: MissingSummariesData) {
  if (items.length === 0) return null;
  return (
    <CollapsibleCard id="tasks" title="משימות" count={items.length} countLabel={`${items.length} פתוחות`} listLabel="פגישות ללא סיכום">
      {items.map((item, at) => (
        <li key={at}>
          <Link href={tasksHref(item.patientId, item.slotId)} className={styles.row}>
            <bdi>{item.name}</bdi>
            <span className={styles.when}>
              <bdi>{item.when}</bdi>
            </span>
          </Link>
        </li>
      ))}
    </CollapsibleCard>
  );
}
