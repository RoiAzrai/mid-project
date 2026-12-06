"use client";

import { useEffect, useState } from "react";

import { formatClock, formatLongDate, msUntilNextMinute } from "../lib/time";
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
      {now ? `${formatLongDate(now, timeZone)}, ${formatClock(now, timeZone)}` : " "}
    </p>
  );
}
