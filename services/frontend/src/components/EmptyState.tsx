import type { ReactNode } from "react";

import styles from "./EmptyState.module.css";
import { Rest } from "./Illustrations";

/** One sentence, and the action that fills the empty place when there is one. `art`: the screen's one scene. */
export function EmptyState({ children, action, art = false }: { children: string; action?: ReactNode; art?: boolean }) {
  return (
    <div className={art ? `${styles.empty} ${styles.scene}` : styles.empty}>
      {art && <Rest className={styles.art} />}
      <p>{children}</p>
      {action}
    </div>
  );
}
