import type { ReactNode } from "react";

import styles from "./PageHeader.module.css";

/** The top of every screen: the title, one line of context, and the screen's main action. */
export function PageHeader({ title, context, action }: { title: string; context?: ReactNode; action?: ReactNode }) {
  return (
    <header className={styles.header}>
      <div className={styles.text}>
        <h1>{title}</h1>
        {context && <p className={styles.context}>{context}</p>}
      </div>
      {action && <div className={styles.action}>{action}</div>}
    </header>
  );
}
