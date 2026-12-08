"use client";

import { useEffect, useState } from "react";

import { DATE_TIME_SEPARATOR, formatClock, formatLongDate, msUntilNextMinute } from "../lib/time";
import styles from "./Greeting.module.css";

/**
 * Today's date and the time, updated on every new minute. Drawn on the client only: the server's
 * "now" would differ from the browser's and break hydration, so nothing is drawn until mounted.
 */
export function Clock({ timeZone }: { timeZone: string }) {
  const [now, setNow] = useState<Date | null>(null);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const tick = () => {
      setNow(new Date());
      timer = setTimeout(tick, msUntilNextMinute(Date.now()));
    };
    tick();
    return () => clearTimeout(timer);
  }, []);

  return (
    <p className={styles.clock}>
      {now ? <DateAndClock date={now} timeZone={timeZone} /> : " "}
    </p>
  );
}

/** Date first, then the time; the time is isolated so it reads correctly inside the Hebrew line. */
export function DateAndClock({ date, timeZone }: { date: Date; timeZone: string }) {
  return (
    <>
      {formatLongDate(date, timeZone)}
      {DATE_TIME_SEPARATOR}
      <bdi>{formatClock(date, timeZone)}</bdi>
    </>
  );
}
