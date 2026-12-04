import styles from "./ui.module.css";

/** A failure message, read out by screen readers as soon as it appears. */
export function FormError({ children }: { children: string }) {
  return (
    <p role="alert" className={styles.error}>
      {children}
    </p>
  );
}
