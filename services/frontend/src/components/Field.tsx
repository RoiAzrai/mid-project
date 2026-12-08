import type { InputHTMLAttributes } from "react";

import styles from "./Field.module.css";

type Props = InputHTMLAttributes<HTMLInputElement> & {
  id: string;
  label: string;
  hint?: string;
};

/** A labelled input: label above, hint below, linked for screen readers. */
export function Field({ id, label, hint, className, ...input }: Props) {
  const hintId = hint ? `${id}-hint` : undefined;
  return (
    <div className={styles.field}>
      <label htmlFor={id} className={styles.label}>
        {label}
      </label>
      <input id={id} aria-describedby={hintId} className={[styles.input, className].filter(Boolean).join(" ")} {...input} />
      {hint && (
        <p id={hintId} className={styles.hint}>
          {hint}
        </p>
      )}
    </div>
  );
}
