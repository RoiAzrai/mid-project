"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";

import { Alert } from "../../../components/Alert";
import { Button } from "../../../components/Button";
import { CalendarLinks } from "../../../components/CalendarLinks";
import { Panel } from "../../../components/Panel";
import { appointmentWhen, confirmText } from "../../../lib/booking-text";
import type { Cell, Day, Week } from "../../../lib/week";
import { bookSlotAction } from "../actions";
import styles from "./booking.module.css";
import { WeekGrid } from "./WeekGrid";

type Props = { week: Week; caption: string; timeZone: string; therapistName: string | null };
type Picked = { day: Day; cell: Cell };
type Message =
  | { tone: "success"; text: string; event: { slotId: string; startIso: string; endIso: string; therapistName: string | null } }
  | { tone: "danger"; text: string };

/** Pick a free cell, confirm, book. Nothing is booked before the confirm button. */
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
          text: `התור נקבע: ${when.day}, ${when.range}.`,
          event: { slotId: result.slotId, startIso: result.startTime, endIso: result.endTime, therapistName },
        });
      } else {
        setMessage({ tone: "danger", text: result.message });
      }
      router.refresh(); // the grid shows the new state, also after a 409 or 404
    });
  }

  return (
    <>
      {/* Always in the page, so a screen reader announces what is put into it. */}
      <div aria-live="polite" className={styles.live}>
        {message?.tone === "success" && (
          <Alert tone="success">
            {message.text} <CalendarLinks event={message.event} />
          </Alert>
        )}
        {message?.tone === "danger" && <Alert tone="danger">{message.text}</Alert>}
      </div>

      {picked && (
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
