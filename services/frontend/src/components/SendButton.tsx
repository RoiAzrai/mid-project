import type { ButtonHTMLAttributes, ReactNode } from "react";

import styles from "./SendButton.module.css";

type Props = ButtonHTMLAttributes<HTMLButtonElement> & { children?: ReactNode };

/** The send button of the chat and of the home page box: a small teal square with an up arrow, in a 44px
 * target. Pass `aria-label` and `title`. While dictating, the check takes this place (`children`). */
export function SendButton({ className, children, ...rest }: Props) {
  return (
    <button type="button" className={[styles.send, className].filter(Boolean).join(" ")} {...rest}>
      <span className={styles.face}>
        <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
          {children ?? <path d="M12 19V5M5 12l7-7 7 7" />}
        </svg>
      </span>
    </button>
  );
}
