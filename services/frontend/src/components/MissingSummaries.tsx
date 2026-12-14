import { tasksHref } from "../app/therapist/TasksCard";
import { WRITE_SUMMARY_LABEL } from "../lib/assistant";
import buttonStyles from "./Button.module.css";
import styles from "./MissingSummaries.module.css";

/**
 * Past meetings without a summary, one "write a summary" link each. The list comes from code (a tool result), never
 * from the model's text, and a link is built only from the item's patient id and slot id, already checked. It opens
 * the new-summary page of that meeting in a new tab: leaving the chat would lose the conversation, which is not
 * stored. Togepy writes no summary: the therapist writes it there.
 */
export function MissingSummaries({ items, label }: { items: { name: string; when: string; patientId: string; slotId: string }[]; label?: string }) {
  return (
    <ul className={styles.list} aria-label={label}>
      {items.map((item, at) => (
        <li key={at} className={styles.item}>
          <span className={styles.text}>
            <bdi>{item.name}</bdi>, <bdi>{item.when}</bdi>
          </span>
          <a
            href={tasksHref(item.patientId, item.slotId)}
            target="_blank"
            rel="noopener"
            className={`${buttonStyles.button} ${buttonStyles.secondary} ${styles.button}`}
            aria-label={`${WRITE_SUMMARY_LABEL} ל${item.name}, ${item.when} (בלשונית חדשה)`}
          >
            {WRITE_SUMMARY_LABEL}
          </a>
        </li>
      ))}
    </ul>
  );
}
