"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

import { Alert } from "./Alert";
import { Button } from "./Button";
import { ConsentMark } from "./ConsentMark";
import { ConfirmDialog } from "./ConfirmDialog";
import { CONSENT_NOTICE, CONSENT_SAVED } from "../lib/recordings";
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
  /** Set where something else is the main thing to do: giving consent is then not the primary button. */
  secondary?: boolean;
  /** Each side's state as an icon with an accessible name, not as words. The therapist's screen keeps the words. */
  marks?: boolean;
};

/** Wraps each time ("10:00", "10:00–10:50") in its own LTR run, so a range keeps its order in an RTL line. */
function withTimes(text: string) {
  return text.split(/(\d{1,2}:\d{2}(?:–\d{1,2}:\d{2})?)/).map((part, at) =>
    at % 2 ? (
      <bdi key={at} dir="ltr">
        {part}
      </bdi>
    ) : (
      part
    ),
  );
}

const word = (granted: boolean) => (granted ? "ניתנה" : "לא ניתנה");

/** Both sides' consent to recording one appointment. Giving and withdrawing both ask first, in a dialog. */
export function ConsentControl({ mine, other, otherName, locked, when, action, secondary = false, marks = false }: Props) {
  const router = useRouter();
  // Which question is open. Nothing is sent until it is confirmed.
  const [asking, setAsking] = useState<"give" | "withdraw" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  function save(consent: boolean) {
    setAsking(null);
    setError(null);
    setSaved(null);
    startTransition(async () => {
      const result = await action(consent);
      if (result.ok) setSaved(consent ? CONSENT_SAVED.given : CONSENT_SAVED.withdrawn);
      else setError(result.message);
      router.refresh();
    });
  }

  return (
    <div className={styles.consent}>
      {marks ? (
        <div className={styles.statusList}>
          <p className={styles.statusLine}>
            <ConsentMark granted={mine} name={`ההסכמה שלך: ${word(mine)}`} />
            ההסכמה שלך
          </p>
          <p className={styles.statusLine}>
            <ConsentMark granted={other} name={`${otherName}: ${word(other)}`} />
            {otherName}
          </p>
        </div>
      ) : (
        <div>
          <p>ההסכמה שלך: {word(mine)}</p>
          <p>
            {otherName}: {word(other)}
          </p>
        </div>
      )}
      {error && <Alert tone="danger">{error}</Alert>}
      {saved && <Alert tone="success">{saved}</Alert>}
      {locked ? (
        <p>ההקלטה הועלתה, ולא ניתן לבטל את ההסכמה.</p>
      ) : !mine ? (
        <Button variant={secondary ? "secondary" : "primary"} onClick={() => setAsking("give")} busy={pending} aria-label={`אני מסכים/ה להקלטה: ${when}`}>
          אני מסכים/ה להקלטה
        </Button>
      ) : (
        <Button variant="secondary" onClick={() => setAsking("withdraw")} busy={pending} aria-label={`ביטול ההסכמה שלי: ${when}`}>
          ביטול ההסכמה שלי
        </Button>
      )}
      {asking === "give" && (
        <ConfirmDialog title="אישור הסכמה להקלטה" confirmLabel="אישור ההסכמה" onConfirm={() => save(true)} onBack={() => setAsking(null)}>
          <p>הפגישה: {withTimes(when)}</p>
          <p>{CONSENT_NOTICE}</p>
        </ConfirmDialog>
      )}
      {asking === "withdraw" && (
        <ConfirmDialog title="ביטול ההסכמה להקלטה" confirmLabel="ביטול ההסכמה" onConfirm={() => save(false)} onBack={() => setAsking(null)}>
          <p>לבטל את ההסכמה להקלטת הפגישה: {withTimes(when)}?</p>
          <p>לא ניתן יהיה להעלות הקלטה שלה, וקובץ שההעלאה שלו לא הושלמה יימחק. פגישות אחרות לא ישתנו.</p>
        </ConfirmDialog>
      )}
    </div>
  );
}
