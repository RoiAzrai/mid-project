"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

import { Alert } from "../../components/Alert";
import { Button } from "../../components/Button";
import { cancelAppointmentAction, type CancelResult } from "./actions";
import styles from "./appointments.module.css";

type Props = { slotId: string; when: string; onDone?: (result: CancelResult) => void };

/** Two steps: "ביטול התור" asks, and only "כן, לבטל את התור" cancels. With onDone, the caller shows the result. */
export function CancelControl({ slotId, when, onDone }: Props) {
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
    <div className={styles.cancel}>
      {error && <Alert tone="danger">{error}</Alert>}
      {asking ? (
        <div role="group" aria-label={`אישור ביטול התור: ${when}`} className={styles.confirm}>
          <p>לבטל את התור?</p>
          <Button variant="secondary" onClick={cancel} disabled={pending} aria-busy={pending}>
            כן, לבטל את התור
          </Button>
          <Button variant="quiet" onClick={() => setAsking(false)} disabled={pending}>
            השארת התור
          </Button>
        </div>
      ) : (
        <Button variant="quiet" onClick={() => { setError(null); setAsking(true); }} aria-label={`ביטול התור: ${when}`}>
          ביטול התור
        </Button>
      )}
    </div>
  );
}
