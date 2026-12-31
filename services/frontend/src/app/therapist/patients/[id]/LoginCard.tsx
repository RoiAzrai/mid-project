"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

import { Alert } from "../../../../components/Alert";
import { Badge } from "../../../../components/Badge";
import { Button } from "../../../../components/Button";
import { ConfirmDialog } from "../../../../components/ConfirmDialog";
import type { PatientLogin } from "../../../../lib/api/schemas";
import { LOGIN_STATUS, type ShownLogin } from "../../../../lib/patient-login";
import { HoldReload } from "../HoldReload";
import { createLoginAction, resetLoginAction, type LoginResult } from "../login-actions";
import styles from "../logins.module.css";
import { PasswordDialog } from "../PasswordDialog";

/** "כניסה למערכת": the patient's username and status, creating a login and resetting it. `login` is null when it cannot be read. */
export function LoginCard({ patientId, login }: { patientId: string; login: PatientLogin | null }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState<string>();
  const [shown, setShown] = useState<ShownLogin>();

  const run = (action: (patientId: string) => Promise<LoginResult>) => {
    setAsking(false);
    setError(undefined);
    startTransition(async () => {
      const result = await action(patientId);
      if (result.ok) return setShown(result.login);
      setError(result.message);
      router.refresh();
    });
  };
  const close = () => {
    setShown(undefined);
    router.refresh();
  };

  return (
    <section className={styles.card} aria-labelledby="login-title">
      <h2 id="login-title">כניסה למערכת</h2>
      {login === null ? (
        <Alert tone="danger">לא הצלחנו לטעון את מצב הכניסה. נסו שוב בעוד רגע.</Alert>
      ) : (
        <div className={styles.row}>
          <div className={styles.facts}>
            {login.username && (
              <span>
                שם משתמש:{" "}
                <bdi dir="ltr" className={styles.username}>
                  {login.username}
                </bdi>
              </span>
            )}
            <Badge tone={LOGIN_STATUS[login.status].tone}>{LOGIN_STATUS[login.status].text}</Badge>
          </div>
          {login.status === "none" ? (
            <Button busy={pending} onClick={() => run(createLoginAction)}>
              יצירת כניסה
            </Button>
          ) : (
            <Button variant="secondary" busy={pending} onClick={() => setAsking(true)}>
              איפוס כניסה
            </Button>
          )}
        </div>
      )}
      {error && <Alert>{error}</Alert>}
      {asking && (
        <ConfirmDialog title="לאפס את הכניסה?" confirmLabel="איפוס" onConfirm={() => run(resetLoginAction)} onBack={() => setAsking(false)}>
          <p>הסיסמה הנוכחית ואפליקציית האימות המחוברת יפסיקו לפעול.</p>
          <p>מכשיר שכבר מחובר יישאר מחובר עד 4 שעות.</p>
          <p>תוצג כאן סיסמה זמנית חדשה, פעם אחת. בכניסה הבאה יהיה צורך לבחור סיסמה ולחבר שוב אפליקציית אימות.</p>
        </ConfirmDialog>
      )}
      {(pending || shown) && <HoldReload />}
      {shown && <PasswordDialog login={shown} onClose={close} />}
    </section>
  );
}
