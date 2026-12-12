import styles from "./Badge.module.css";
import { Spinner } from "./Spinner";

export type BadgeTone = "neutral" | "success" | "pending" | "warning" | "danger";

const MARK: Record<BadgeTone, string> = { neutral: "", success: "✓", pending: "", warning: "!", danger: "✕" };

/** A status in words, with a mark: never colour alone. `busy`: still being worked on, so a small spinner turns beside the word. */
export function Badge({ tone = "neutral", compact = false, busy = false, children }: { tone?: BadgeTone; compact?: boolean; busy?: boolean; children: string }) {
  return (
    <span className={`${styles.badge} ${styles[tone]}${compact ? ` ${styles.compact}` : ""}`}>
      {busy && <Spinner size="sm" decorative />}
      {MARK[tone] && <span aria-hidden="true">{MARK[tone]}</span>}
      {children}
    </span>
  );
}
