import styles from "./Badge.module.css";

export type BadgeTone = "neutral" | "success" | "warning" | "danger";

const MARK: Record<BadgeTone, string> = { neutral: "", success: "✓", warning: "!", danger: "✕" };

/** A status in words, with a mark: never colour alone. */
export function Badge({ tone = "neutral", children }: { tone?: BadgeTone; children: string }) {
  return (
    <span className={`${styles.badge} ${styles[tone]}`}>
      {MARK[tone] && <span aria-hidden="true">{MARK[tone]}</span>}
      {children}
    </span>
  );
}
