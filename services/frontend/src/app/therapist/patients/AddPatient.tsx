"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

import { Alert } from "../../../components/Alert";
import { Button } from "../../../components/Button";
import { Field } from "../../../components/Field";
import type { ShownLogin } from "../../../lib/patient-login";
import { HoldReload } from "./HoldReload";
import { addPatientAction } from "./login-actions";
import styles from "./logins.module.css";
import { PasswordDialog } from "./PasswordDialog";

/** Adds a patient with a login, AUTH_MODE=cognito only. */
export function AddPatient() {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string>();
  const [shown, setShown] = useState<ShownLogin>();
  /** A patient who was added without a login. */
  const [withoutLogin, setWithoutLogin] = useState<string>();

  const add = (form: FormData) => {
    setError(undefined);
    startTransition(async () => {
      const result = await addPatientAction({ name: String(form.get("name") ?? ""), gender: String(form.get("gender") ?? "") });
      if (!result.ok) return setError(result.message);
      setOpen(false);
      if (result.login) return setShown(result.login);
      setWithoutLogin(result.patientId);
      router.refresh();
    });
  };
  const start = () => {
    setWithoutLogin(undefined);
    setError(undefined);
    setOpen(true);
  };
  const close = () => {
    setShown(undefined);
    router.refresh();
  };

  return (
    <div className={styles.add}>
      {open ? (
        <form action={add} className={styles.form} aria-label="הוספת מטופל/ת">
          <Field id="name" name="name" label="שם" required maxLength={200} autoFocus autoComplete="off" dir="auto" />
          <fieldset className={styles.genders}>
            <legend>מגדר</legend>
            <label>
              <input type="radio" name="gender" value="female" required /> נקבה
            </label>
            <label>
              <input type="radio" name="gender" value="male" required /> זכר
            </label>
          </fieldset>
          {error && <Alert>{error}</Alert>}
          <div className={styles.actions}>
            <Button type="submit" busy={pending}>
              הוספה ויצירת כניסה
            </Button>
            <Button variant="secondary" disabled={pending} onClick={() => setOpen(false)}>
              ביטול
            </Button>
          </div>
        </form>
      ) : (
        <Button variant="secondary" onClick={start}>
          הוספת מטופל/ת
        </Button>
      )}
      {withoutLogin && (
        <Alert tone="info">
          המטופל/ת נוסף/ה, אבל הכניסה למערכת לא נוצרה.{" "}
          <Link href={`/therapist/patients/${encodeURIComponent(withoutLogin)}`}>אפשר ליצור אותה בדף המטופל/ת</Link>
        </Alert>
      )}
      {(pending || shown) && <HoldReload />}
      {shown && <PasswordDialog login={shown} onClose={close} />}
    </div>
  );
}
