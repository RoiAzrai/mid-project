"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

import { Alert } from "./Alert";
import { Button } from "./Button";
import styles from "./ConsentControl.module.css";

type Result = { ok: true } | { ok: false; message: string };

type Props = {
  mine: boolean;
  other: boolean;
  /** For example "הסכמת המטופל/ת". The other side is shown, never changed from here. */
  otherName: string;
  /** Changes the signed-in user's own consent: the service picks the side by their role. */
  action: (consent: boolean) => Promise<Result>;
};

const word = (granted: boolean) => (granted ? "ניתנה" : "לא ניתנה");

/** Both sides' consent to recording. Withdrawing asks first. */
export function ConsentControl({ mine, other, otherName, action }: Props) {
  const router = useRouter();
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  function save(consent: boolean) {
    setError(null);
    startTransition(async () => {
      const result = await action(consent);
      if (!result.ok) setError(result.message);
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
      {!mine ? (
        <Button onClick={() => save(true)} disabled={pending} aria-busy={pending}>
          אני מסכים/ה להקלטה
        </Button>
      ) : asking ? (
        <div role="group" aria-label="אישור ביטול ההסכמה" className={styles.confirm}>
          <p>
            לבטל את ההסכמה להקלטה? ההקלטות והתמלולים יימחקו, וסיכומים שלא אושרו יבוטלו. סיכומים שאושרו יישארו. לא ניתן
            לשחזר, ולא ניתן יהיה להעלות הקלטות חדשות.
          </p>
          <Button onClick={() => save(false)} disabled={pending} aria-busy={pending}>
            כן, לבטל את ההסכמה
          </Button>
          <Button variant="quiet" onClick={() => setAsking(false)} disabled={pending}>
            לא, להשאיר
          </Button>
        </div>
      ) : (
        <Button variant="secondary" onClick={() => setAsking(true)}>
          ביטול ההסכמה שלי
        </Button>
      )}
    </div>
  );
}
