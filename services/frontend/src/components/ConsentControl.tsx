"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

import { Alert } from "./Alert";
import { Button } from "./Button";
import { CONSENT_SAVED } from "../lib/recordings";
import styles from "./ConsentControl.module.css";

type Result = { ok: true } | { ok: false; message: string };

type Props = {
  mine: boolean;
  other: boolean;
  /** For example "הסכמת המטופל/ת". The other side is shown, never changed from here. */
  otherName: string;
  /** The upload is confirmed: neither side can withdraw any more. */
  locked: boolean;
  /** Names the appointment in the buttons' accessible names: a page has one control per appointment. */
  when: string;
  /** Changes the signed-in user's own consent to this appointment: the service picks the side by their role. */
  action: (consent: boolean) => Promise<Result>;
};

const word = (granted: boolean) => (granted ? "ניתנה" : "לא ניתנה");

/** Both sides' consent to recording one appointment. Withdrawing asks first. */
export function ConsentControl({ mine, other, otherName, locked, when, action }: Props) {
  const router = useRouter();
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  function save(consent: boolean) {
    setError(null);
    setSaved(null);
    startTransition(async () => {
      const result = await action(consent);
      if (result.ok) setSaved(consent ? CONSENT_SAVED.given : CONSENT_SAVED.withdrawn);
      else setError(result.message);
      setAsking(false);
      router.refresh();
    });
  }

  return (
    <div className={styles.consent}>
      <div>
        <p>ההסכמה שלך: {word(mine)}</p>
        <p>
          {otherName}: {word(other)}
        </p>
      </div>
      {error && <Alert tone="danger">{error}</Alert>}
      {saved && <Alert tone="success">{saved}</Alert>}
      {locked ? (
        <p>ההקלטה הועלתה, ולא ניתן לבטל את ההסכמה.</p>
      ) : !mine ? (
        <Button onClick={() => save(true)} disabled={pending} aria-busy={pending} aria-label={`אני מסכים/ה להקלטה: ${when}`}>
          אני מסכים/ה להקלטה
        </Button>
      ) : asking ? (
        <div role="group" aria-label={`אישור ביטול ההסכמה: ${when}`} className={styles.confirm}>
          <p>
            לבטל את ההסכמה להקלטת הפגישה הזו? לא ניתן יהיה להעלות הקלטה שלה, וקובץ שההעלאה שלו לא הושלמה יימחק. פגישות
            אחרות לא ישתנו.
          </p>
          <Button onClick={() => save(false)} disabled={pending} aria-busy={pending}>
            כן, לבטל את ההסכמה
          </Button>
          <Button variant="quiet" onClick={() => setAsking(false)} disabled={pending}>
            לא, להשאיר
          </Button>
        </div>
      ) : (
        <Button variant="secondary" onClick={() => setAsking(true)} aria-label={`ביטול ההסכמה שלי: ${when}`}>
          ביטול ההסכמה שלי
        </Button>
      )}
    </div>
  );
}
