import { googleCalendarUrl, icsDataUrl, type CalendarEvent } from "../lib/calendar";
import buttonStyles from "./Button.module.css";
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

/**
 * "Add to Google Calendar" as an icon-only secondary button (a link): a calendar with a plus and a round "G"
 * badge, in plain text, not the Google logo. The same link, new tab and rel as the text version.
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
      <svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
        <rect x="3" y="5" width="16" height="14" rx="2" />
        <path d="M3 10h16M8 3v4M14 3v4M9 14.5h4M11 12.5v4" />
        <g aria-hidden="true">
          <circle className={styles.badge} cx="18" cy="18" r="5.5" strokeWidth="1.5" />
          <text className={styles.badgeLetter} x="18" y="20.8" textAnchor="middle" fontSize="7.5" fontWeight="700" stroke="none">
            G
          </text>
        </g>
      </svg>
    </a>
  );
}
