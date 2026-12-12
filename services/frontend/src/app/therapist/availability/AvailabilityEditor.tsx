"use client";

// The week grid with its actions. One click is one write, with no confirm step: toggles are frequent,
// so the result is a status line, not a dialog.
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";

import { Alert } from "../../../components/Alert";
import { Button } from "../../../components/Button";
import { gridCellName, ScheduleGrid } from "../../../components/ScheduleGrid";
import { dayMonth, weekdayName } from "../../../lib/booking-text";
import { type CellAction, cellActions, focusAfter, type FocusTarget, type GridCell, type GridDay } from "../../../lib/grid";
import { AVAILABILITY_SUCCESS } from "../../../lib/therapist-text";
import { cancelSlotAction, openSlotAction, setSlotPublishedAction } from "./actions";
import styles from "./availability.module.css";

const LABELS: Record<CellAction, string> = { open: "פתיחת שעה", hide: "הסתרה", publish: "פרסום", cancel: "ביטול השעה" };

const buttonId = ({ date, hour, action }: FocusTarget) => `slot-${date}-${hour}-${action}`;

type Props = { days: GridDay[]; week: number; caption: string };

export function AvailabilityEditor({ days, week, caption }: Props) {
  const router = useRouter();
  const [message, setMessage] = useState<{ tone: "success" | "danger"; text: string } | null>(null);
  const [pending, startTransition] = useTransition();
  // The write whose control was disabled, and so lost the focus, with the grid it was made on.
  const written = useRef<(FocusTarget & { days: GridDay[] }) | null>(null);

  useEffect(() => {
    const last = written.current;
    if (!last || pending || last.days === days) return; // wait for the refreshed grid
    written.current = null;
    // Never take the focus from where the user has moved it meanwhile.
    if (document.activeElement && document.activeElement !== document.body) return;
    const target = focusAfter(days, last);
    if (target) document.getElementById(buttonId(target))?.focus();
  }, [days, pending]);

  function run(action: CellAction, day: GridDay, cell: GridCell) {
    setMessage(null); // so the same text is announced again
    written.current = { date: day.date, hour: cell.hour, action, days };
    startTransition(async () => {
      const result =
        action === "open"
          ? await openSlotAction({ week, date: day.date, hour: cell.hour })
          : action === "cancel"
            ? await cancelSlotAction(cell.slotId!)
            : await setSlotPublishedAction(cell.slotId!, action === "publish");
      setMessage(result.ok ? { tone: "success", text: AVAILABILITY_SUCCESS[action] } : { tone: "danger", text: result.message });
      router.refresh(); // the grid shows the real state, also after a refusal
    });
  }

  return (
    <>
      {/* Always in the page, so a screen reader announces what is put into it. */}
      <div aria-live="polite" className={styles.live}>
        {message && <Alert tone={message.tone}>{message.text}</Alert>}
      </div>
      <ScheduleGrid
        days={days}
        caption={caption}
        renderAction={(day, cell) => {
          const actions = cellActions(cell);
          if (actions.length === 0) return null;
          const when = `${weekdayName(day.date)}, ${dayMonth(day.date)}, ${cell.startText}`;
          return (
            <div className={styles.actions} role="group" aria-label={gridCellName(day, cell, true)}>
              {actions.map((action) => {
                const id = buttonId({ date: day.date, hour: cell.hour, action });
                return (
                  <Button
                    key={action}
                    id={id}
                    variant="secondary"
                    aria-label={`${LABELS[action]}: ${when}`}
                    disabled={pending}
                    // The spinner turns only on the button that was pressed; the others are disabled.
                    busy={pending && written.current !== null && buttonId(written.current) === id}
                    onClick={() => run(action, day, cell)}
                  >
                    {LABELS[action]}
                  </Button>
                );
              })}
            </div>
          );
        }}
      />
    </>
  );
}
