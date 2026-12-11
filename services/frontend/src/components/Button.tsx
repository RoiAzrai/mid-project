import type { ButtonHTMLAttributes } from "react";

import styles from "./Button.module.css";
import { Spinner } from "./Spinner";

export type ButtonVariant = "primary" | "secondary" | "quiet" | "danger";

type Props = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: ButtonVariant;
  /** Waiting for the server: a small spinner before the label, which stays as it is. The button is disabled. */
  busy?: boolean;
};

/** The label says what happens ("קביעת התור"), never "שליחה". */
export function Button({ variant = "primary", busy, disabled, className, children, type = "button", ...rest }: Props) {
  const classes = [styles.button, styles[variant], busy && styles.busy, className].filter(Boolean).join(" ");
  return (
    <button type={type} className={classes} disabled={busy === undefined ? disabled : Boolean(disabled) || busy} aria-busy={busy} {...rest}>
      {busy && (
        <span className={styles.spin}>
          <Spinner size="sm" decorative />
        </span>
      )}
      {children}
    </button>
  );
}
