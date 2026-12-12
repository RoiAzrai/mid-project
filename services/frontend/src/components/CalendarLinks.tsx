import { googleCalendarUrl, type CalendarEvent } from "../lib/calendar";
import { CalendarPlusIcon } from "./CalendarPlusIcon";
import buttonStyles from "./Button.module.css";
import styles from "./CalendarLinks.module.css";

/** The "add to Google Calendar" link of the booking confirmation: the calendar-plus icon, then the text. No clinical text (lib/calendar.ts). */
export function CalendarLinks({ event }: { event: CalendarEvent }) {
  return (
    <span className={styles.links}>
      <a href={googleCalendarUrl(event)} target="_blank" rel="noopener noreferrer">
        <CalendarPlusIcon size={20} />
        <span>הוסף ליומן Google</span>
      </a>
    </span>
  );
}

/**
 * "Add to Google Calendar" as an icon-only secondary button (a link): the calendar-plus icon.
 * The same link, new tab and rel as the text version.
 */
export function GoogleCalendarIconLink({ event, when, className = "" }: { event: CalendarEvent; when: string; className?: string }) {
  // The name says which appointment, so several rows can be told apart: "הוספה ליומן Google: יום שלישי, 09:00–09:50".
  const name = `הוספה ליומן Google: ${when}`;
  return (
    <a
      href={googleCalendarUrl(event)}
      target="_blank"
      rel="noopener noreferrer"
      className={`${buttonStyles.button} ${buttonStyles.secondary} ${styles.iconLink} ${className}`.trim()}
      aria-label={name}
      title={name}
    >
      <CalendarPlusIcon />
    </a>
  );
}
