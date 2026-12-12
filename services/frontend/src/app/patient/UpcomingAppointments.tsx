"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

import { Alert } from "../../components/Alert";
import { Button } from "../../components/Button";
import { cancelAppointmentAction, type CancelResult } from "./actions";
import styles from "./appointments.module.css";

type Props = {
  slotId: string;
  when: string;
  onDone?: (result: CancelResult) => void;
  /** In an appointment's row: the first step is an icon-only button. The two steps and their texts are the same. */
  iconOnly?: boolean;
};

/** Two steps: "ביטול התור" asks, and only "כן, לבטל את התור" cancels. With onDone, the caller shows the result. */
export function CancelControl({ slotId, when, onDone, iconOnly = false }: Props) {
  const router = useRouter();
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  function cancel() {
    startTransition(async () => {
      const result = await cancelAppointmentAction(slotId);
      if (onDone) onDone(result);
      else if (!result.ok) setError(result.message);
      setAsking(false);
      router.refresh(); // the list shows what the service holds, also after a 409
    });
  }

  return (
    <div className={iconOnly ? styles.cancelInRow : styles.cancel}>
      {error && <Alert tone="danger">{error}</Alert>}
      {asking ? (
        <div role="group" aria-label={`אישור ביטול התור: ${when}`} className={styles.confirm}>
          <p>לבטל את התור?</p>
          <Button variant="secondary" onClick={cancel} busy={pending}>
            כן, לבטל את התור
          </Button>
          <Button variant="secondary" onClick={() => setAsking(false)} disabled={pending}>
            השארת התור
          </Button>
        </div>
      ) : iconOnly ? (
        <Button
          variant="danger"
          className={styles.iconButton}
          onClick={() => {
            setError(null);
            setAsking(true);
          }}
          aria-label={`ביטול התור: ${when}`}
          title={`ביטול התור: ${when}`}
        >
          <svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
            <rect x="4" y="5" width="16" height="15" rx="2" />
            <path d="M4 10h16M8 3v4M16 3v4M3 3l18 18" />
          </svg>
        </Button>
      ) : (
        <Button variant="quiet" onClick={() => { setError(null); setAsking(true); }} aria-label={`ביטול התור: ${when}`}>
          ביטול התור
        </Button>
      )}
    </div>
  );
}
