import type { ReactNode } from "react";

import styles from "./EmptyState.module.css";

/** One sentence, and the action that fills the empty place when there is one. */
export function EmptyState({ children, action }: { children: string; action?: ReactNode }) {
  return (
    <div className={styles.empty}>
      <p>{children}</p>
      {action}
    </div>
  );
}
