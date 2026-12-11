import { Spinner } from "./Spinner";
import styles from "./Thinking.module.css";

/** The spinner and a short text. With reduced motion the spinner stands still. */
export function Thinking({ label, note }: { label: string; note: string }) {
  return (
    <div role="status" aria-label={`${label}. ${note}`} className={styles.thinking}>
      <p className={styles.line}>
        <Spinner size="md" decorative />
        {label}
      </p>
      <p className={styles.note}>{note}</p>
    </div>
  );
}
