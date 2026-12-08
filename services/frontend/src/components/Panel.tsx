import type { HTMLAttributes } from "react";

import styles from "./Panel.module.css";

/** Only for content that really is a separate unit (the login form, the brief, the shown-once box). */
export function Panel({ className, ...rest }: HTMLAttributes<HTMLElement>) {
  return <section className={[styles.panel, className].filter(Boolean).join(" ")} {...rest} />;
}
