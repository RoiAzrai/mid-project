import { CollapsibleCard } from "../../../../components/CollapsibleCard";
import card from "../../../../components/CollapsibleCard.module.css";
import { EmptyState } from "../../../../components/EmptyState";
import type { UpcomingMeeting } from "../../../../lib/meetings";
import { appointmentsLabel } from "../../../../lib/recordings";
import styles from "./patient.module.css";

/** As in patient.module.css: the list is this many rows high, and scrolls with more. */
const VISIBLE_ROWS = 5;

/** "פגישות עתידיות", soonest first. Read only: a row is not a link. */
export function UpcomingCard({ meetings }: { meetings: UpcomingMeeting[] }) {
  return (
    <CollapsibleCard
      id="upcoming"
      title="פגישות עתידיות"
      count={meetings.length}
      countLabel={appointmentsLabel(meetings.length)}
      listLabel="פגישות עתידיות"
      listClassName={styles.upcomingList}
      listTabIndex={meetings.length > VISIBLE_ROWS ? 0 : undefined}
      empty={<EmptyState>אין פגישות עתידיות</EmptyState>}
    >
      {meetings.map((meeting) => (
        <li key={meeting.slotId} className={`${card.row} ${styles.upcomingRow}`}>
          <bdi>{meeting.date}</bdi>
          <span className={card.when}>
            <bdi dir="ltr">{meeting.time}</bdi>
          </span>
        </li>
      ))}
    </CollapsibleCard>
  );
}
