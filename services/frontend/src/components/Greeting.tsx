import type { ReactNode } from "react";

import { Clock, DateAndClock } from "./Clock";
import styles from "./Greeting.module.css";
import { Dawn } from "./Illustrations";

type Props = { displayName: string; previousLoginAt?: string | null; timeZone: string; children?: ReactNode };

/** The band at the top of both home screens: who, today's date and time, the last login and one line more. */
export function Greeting({ displayName, previousLoginAt, timeZone, children }: Props) {
  const previous = previousLoginAt ? new Date(previousLoginAt) : null;
  return (
    <section className={styles.greeting} aria-labelledby="greeting-title">
      <div className={styles.text}>
        <h1 id="greeting-title" className={styles.title}>
          שלום {displayName}
        </h1>
        <Clock timeZone={timeZone} />
        {children}
        {previousLoginAt !== undefined && (
          <p className={styles.lastLogin}>
            {previous ? (
              <>
                התחברות אחרונה: <DateAndClock date={previous} timeZone={timeZone} />
              </>
            ) : (
              "זו הכניסה הראשונה שלך"
            )}
          </p>
        )}
      </div>
      <Dawn className={styles.art} />
    </section>
  );
}
