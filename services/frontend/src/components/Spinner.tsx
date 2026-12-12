import type { CSSProperties } from "react";

import styles from "./Spinner.module.css";

export type SpinnerSize = "sm" | "md" | "lg";

type Props = {
  size?: SpinnerSize;
  /** Read by screen readers. Hebrew, because the page is. */
  label?: string;
  /** Inside something that already says what is happening (a button, a status text): no role, no label. */
  decorative?: boolean;
};

const BARS = Array.from({ length: 12 }, (_, at) => at);

/** The one loading indicator: twelve bars that fade in turn. It takes the text colour of where it sits. */
export function Spinner({ size = "md", label = "טוען", decorative = false }: Props) {
  const a11y = decorative ? { "aria-hidden": "true" as const } : { role: "status" };
  return (
    <span className={`${styles.root} ${styles[size]}`} {...a11y}>
      <span className={styles.bars}>
        {BARS.map((at) => (
          <i key={at} className={styles.bar} style={{ "--i": at } as CSSProperties} />
        ))}
      </span>
      {!decorative && <span className="visually-hidden">{label}</span>}
    </span>
  );
}
