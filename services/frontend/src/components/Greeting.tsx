import { formatClock, formatLongDate } from "../lib/time";
import { Clock } from "./Clock";
import styles from "./Greeting.module.css";

type Props = { displayName: string; previousLoginAt: string | null; timeZone: string };

/** The top of both home screens: who, today's date and time, and the last login. */
export function Greeting({ displayName, previousLoginAt, timeZone }: Props) {
  const previous = previousLoginAt ? new Date(previousLoginAt) : null;
  return (
    <section className={styles.greeting} aria-labelledby="greeting-title">
      <h1 id="greeting-title" className={styles.title}>
        שלום {displayName}
      </h1>
      <Clock timeZone={timeZone} />
      <p className={styles.lastLogin}>
        {previous
          ? `התחברות אחרונה: ${formatLongDate(previous, timeZone)}, ${formatClock(previous, timeZone)}`
          : "זו הכניסה הראשונה שלך"}
      </p>
    </section>
  );
}
