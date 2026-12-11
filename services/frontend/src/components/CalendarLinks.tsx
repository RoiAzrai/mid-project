import { googleCalendarUrl, icsDataUrl, type CalendarEvent } from "../lib/calendar";
import styles from "./CalendarLinks.module.css";

/** Google Calendar and .ics links for one appointment. The entry holds no clinical text (lib/calendar.ts). */
export function CalendarLinks({ event }: { event: CalendarEvent }) {
  return (
    <span className={styles.links}>
      <a href={googleCalendarUrl(event)} target="_blank" rel="noopener noreferrer">
        הוסף ליומן Google
      </a>
      <a href={icsDataUrl(event)} download="therabrief-appointment.ics">
        {/* One element: the link is a flex box, which would split the text and drop the space. */}
        <span>
          הורדה כקובץ <bdi dir="ltr">.ics</bdi>
        </span>
      </a>
    </span>
  );
}
