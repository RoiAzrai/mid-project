"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";

import { Alert } from "../../../components/Alert";
import { Button } from "../../../components/Button";
import { CalendarLinks } from "../../../components/CalendarLinks";
import { Panel } from "../../../components/Panel";
import { appointmentWhen, confirmText, dayMonth, weekdayName } from "../../../lib/booking-text";
import type { Cell, Day, Week } from "../../../lib/week";
import { bookSlotAction, type CancelResult } from "../actions";
import { CancelControl } from "../UpcomingAppointments";
import styles from "./booking.module.css";
import { WeekGrid } from "./WeekGrid";

type Props = { week: Week; caption: string; timeZone: string; therapistName: string | null };
type Picked = { day: Day; cell: Cell };
type Message =
  | { tone: "success"; text: string; range?: string; event?: { slotId: string; startIso: string; endIso: string; therapistName: string | null } }
  | { tone: "danger"; text: string };

/** The day and time of a picked cell, as the home page writes them. */
const cellDay = ({ day }: Picked) => `${weekdayName(day.date)}, ${dayMonth(day.date)}`;
const cellRange = ({ cell }: Picked) => `${cell.startText}–${cell.endText}`;
const cellWhen = (picked: Picked) => `${cellDay(picked)}, ${cellRange(picked)}`;

/** Pick a free cell, confirm, book; or pick my own and cancel. Nothing changes before a confirm button. */
export function BookingScreen({ week, caption, timeZone, therapistName }: Props) {
  const router = useRouter();
  const [picked, setPicked] = useState<Picked | null>(null);
  const [message, setMessage] = useState<Message | null>(null);
  const [pending, startTransition] = useTransition();
  const panel = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (picked) panel.current?.focus();
  }, [picked]);

  function confirm() {
    const slotId = picked?.cell.slotId;
    if (!slotId) return;
    startTransition(async () => {
      const result = await bookSlotAction(slotId);
      setPicked(null);
      if (result.ok) {
        const when = appointmentWhen(result.startTime, result.endTime, timeZone);
        setMessage({
          tone: "success",
          text: `התור נקבע: ${when.day},`,
          range: when.range,
          event: { slotId: result.slotId, startIso: result.startTime, endIso: result.endTime, therapistName },
        });
      } else {
        setMessage({ tone: "danger", text: result.message });
      }
      router.refresh(); // the grid shows the new state, also after a 409 or 404
    });
  }

  function cancelled(result: CancelResult, when: { day: string; range: string }) {
    setPicked(null);
    setMessage(
      result.ok ? { tone: "success", text: `התור בוטל: ${when.day},`, range: when.range } : { tone: "danger", text: result.message },
    );
  }

  return (
    <>
      {/* Always in the page, so a screen reader announces what is put into it. */}
      <div aria-live="polite" className={styles.live}>
        {message?.tone === "success" && (
          <Alert tone="success">
            {message.text}
            {/* LTR on its own: in the RTL line "10:00–10:50" would otherwise read "10:50–10:00". */}
            {message.range && (
              <>
                {" "}
                <bdi dir="ltr">{message.range}</bdi>.
              </>
            )}{" "}
            {message.event && <CalendarLinks event={message.event} />}
          </Alert>
        )}
        {message?.tone === "danger" && <Alert tone="danger">{message.text}</Alert>}
      </div>

      {picked?.cell.state === "mine" && picked.cell.slotId && (
        <div ref={panel} tabIndex={-1} className={styles.confirm}>
          <Panel aria-label="ביטול תור קיים">
            <p className={styles.confirmText}>
              התור שלך: {cellDay(picked)}, <bdi dir="ltr">{cellRange(picked)}</bdi>
            </p>
            <div className={styles.actions}>
              {/* Keyed by slot: another appointment starts again at the first step. */}
              <CancelControl
                key={picked.cell.slotId}
                slotId={picked.cell.slotId}
                when={cellWhen(picked)}
                onDone={(result) => cancelled(result, { day: cellDay(picked), range: cellRange(picked) })}
              />
              <Button variant="secondary" onClick={() => setPicked(null)}>
                חזרה
              </Button>
            </div>
          </Panel>
        </div>
      )}

      {picked?.cell.state === "free" && (
        <div ref={panel} tabIndex={-1} className={styles.confirm}>
          <Panel aria-label="אישור קביעת תור">
            <p className={styles.confirmText}>{confirmText(picked.day, picked.cell)}</p>
            <div className={styles.actions}>
              <Button onClick={confirm} disabled={pending} aria-busy={pending}>
                קביעת התור
              </Button>
              <Button variant="secondary" onClick={() => setPicked(null)} disabled={pending}>
                חזרה
              </Button>
            </div>
          </Panel>
        </div>
      )}

      <WeekGrid
        week={week}
        caption={caption}
        selectedIso={picked?.cell.startIso ?? null}
        busy={pending}
        onPick={(day, cell) => {
          setMessage(null);
          setPicked({ day, cell });
        }}
      />
    </>
  );
}
