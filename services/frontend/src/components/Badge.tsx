import styles from "./Badge.module.css";

export type BadgeTone = "neutral" | "success" | "pending" | "warning" | "danger";

const MARK: Record<BadgeTone, string> = { neutral: "", success: "✓", pending: "", warning: "!", danger: "✕" };

/** A status in words, with a mark: never colour alone. */
export function Badge({ tone = "neutral", compact = false, children }: { tone?: BadgeTone; compact?: boolean; children: string }) {
  return (
    <span className={`${styles.badge} ${styles[tone]}${compact ? ` ${styles.compact}` : ""}`}>
      {MARK[tone] && <span aria-hidden="true">{MARK[tone]}</span>}
      {children}
    </span>
  );
}
