import styles from "./ConsentMark.module.css";

/**
 * One side's consent as an icon: a check when given, a cross when not. Never colour alone: the icon has its own
 * shape and a name ("ההסכמה שלך: ניתנה") for screen readers.
 */
export function ConsentMark({ granted, name }: { granted: boolean; name: string }) {
  return (
    <span className={`${styles.mark} ${granted ? styles.given : styles.notGiven}`}>
      <svg role="img" aria-label={name} viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" focusable="false">
        {granted ? <path d="M5 12.5l4.5 4.5L19 7.5" /> : <path d="M6 6l12 12M18 6L6 18" />}
      </svg>
    </span>
  );
}
