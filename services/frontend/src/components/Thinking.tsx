import styles from "./Thinking.module.css";

/** Three softly pulsing dots and a short text. With reduced motion the dots stand still. */
export function Thinking({ label, note }: { label: string; note: string }) {
  return (
    <div role="status" aria-label={`${label}. ${note}`} className={styles.thinking}>
      <p className={styles.line}>
        <span className={styles.dots} aria-hidden="true">
          <span />
          <span />
          <span />
        </span>
        {label}
      </p>
      <p className={styles.note}>{note}</p>
    </div>
  );
}
