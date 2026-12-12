"use client";

import { useState } from "react";

import { ChevronToggle } from "../../../components/ChevronToggle";
import { ConsentControl } from "../../../components/ConsentControl";
import { ConsentMark } from "../../../components/ConsentMark";
import styles from "./consent.module.css";

type Props = {
  slotId: string;
  day: string;
  range: string;
  consent: { patient: boolean; therapist: boolean; locked: boolean };
  action: (consent: boolean) => Promise<{ ok: true } | { ok: false; message: string }>;
};

const word = (granted: boolean) => (granted ? "ניתנה" : "לא ניתנה");

/**
 * One appointment: closed, it is a single row (date and time, the two consent marks, a chevron); open, it shows the
 * consent button and the notes. The state is this component's own, so a refresh after saving keeps the row as it was.
 */
export function ConsentRow({ slotId, day, range, consent, action }: Props) {
  const [open, setOpen] = useState(false);
  const bodyId = `consent-body-${slotId}`;
  const when = `${day}, ${range}`;
  return (
    <li className={styles.item}>
      <div className={styles.row}>
        <h2 className={styles.when}>
          {day}, <bdi dir="ltr">{range}</bdi>
        </h2>
        <span className={styles.marks}>
          <span className={styles.markItem}>
            <ConsentMark granted={consent.patient} name={`ההסכמה שלך: ${word(consent.patient)}`} />
            <span className={styles.markLabel} aria-hidden="true">
              את/ה
            </span>
          </span>
          <span className={styles.markItem}>
            <ConsentMark granted={consent.therapist} name={`הסכמת המטפל/ת: ${word(consent.therapist)}`} />
            <span className={styles.markLabel} aria-hidden="true">
              מטפל/ת
            </span>
          </span>
        </span>
        <ChevronToggle open={open} onToggle={() => setOpen(!open)} controls={bodyId} label={`פרטי ההסכמה: ${when}`} />
      </div>
      <div id={bodyId} className={styles.body} hidden={!open}>
        <ConsentControl marks mine={consent.patient} other={consent.therapist} otherName="הסכמת המטפל/ת" locked={consent.locked} when={when} action={action} />
      </div>
    </li>
  );
}
