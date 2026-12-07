import { Clock, DateAndClock } from "./Clock";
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
        {previous ? (
          <>
            התחברות אחרונה: <DateAndClock date={previous} timeZone={timeZone} />
          </>
        ) : (
          "זו הכניסה הראשונה שלך"
        )}
      </p>
    </section>
  );
}
