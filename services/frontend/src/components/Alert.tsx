import type { ReactNode } from "react";

import styles from "./Alert.module.css";

type Tone = "danger" | "success" | "info";

/** A message about what just happened. Errors say what went wrong and what to do next. */
export function Alert({ tone = "danger", id, children }: { tone?: Tone; id?: string; children: ReactNode }) {
  return (
    <p id={id} role={tone === "danger" ? "alert" : "status"} className={`${styles.alert} ${styles[tone]}`}>
      {children}
    </p>
  );
}
