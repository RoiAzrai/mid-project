import type { ButtonHTMLAttributes } from "react";

import { Button } from "./Button";
import styles from "./SendButton.module.css";
import { Spinner } from "./Spinner";

type Props = Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children"> & {
  /** Waiting for the server: a small spinner in place of the icon. */
  waiting?: boolean;
};

/** The round, icon-only send button of the chat and of the home page box. Pass `aria-label` and `title`. */
export function SendButton({ waiting = false, className, ...rest }: Props) {
  return (
    <Button className={[styles.send, className].filter(Boolean).join(" ")} {...rest}>
      {waiting ? (
        <Spinner size="sm" decorative />
      ) : (
        <svg className={styles.icon} viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
          <path d="M21 3 10 14M21 3l-7 18-4-7-7-4z" />
        </svg>
      )}
    </Button>
  );
}
