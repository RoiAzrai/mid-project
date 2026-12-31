"use client";

import { useActionState, useState, type ReactNode } from "react";

import { Alert } from "../../components/Alert";
import { Button } from "../../components/Button";
import { Field } from "../../components/Field";
import { SubmitButton } from "../../components/SubmitButton";
import { messageFor } from "../../lib/messages.he";
import { connectApp, sendCode, setNewPassword, startOver, type LoginState } from "./actions";
import styles from "./login.module.css";

type Action = (previous: LoginState, form: FormData) => Promise<LoginState>;

/** A step after the password: its fields, its error, and a way back to the username and password. */
function StepForm({ action, submit, children }: { action: Action; submit: string; children: ReactNode }) {
  const [state, send] = useActionState<LoginState, FormData>(action, {});
  return (
    <>
      <form action={send} className={styles.form} aria-describedby={state.error ? "login-error" : undefined}>
        {children}
        {state.error && <Alert id="login-error">{messageFor(state.error)}</Alert>}
        <SubmitButton>{submit}</SubmitButton>
      </form>
      <form action={startOver} className={styles.restart}>
        <SubmitButton variant="quiet">התחלה מחדש</SubmitButton>
      </form>
    </>
  );
}

function CodeField({ autoFocus }: { autoFocus?: boolean }) {
  return (
    <Field
      id="code"
      name="code"
      label="קוד בן 6 ספרות"
      required
      autoFocus={autoFocus}
      inputMode="numeric"
      autoComplete="one-time-code"
      maxLength={7} // "123 456"
      className="ltr"
    />
  );
}

export function NewPasswordForm({ rules }: { rules: string[] }) {
  return (
    <StepForm action={setNewPassword} submit="שמירת הסיסמה">
      <div className={styles.rules}>
        <p id="password-rules">הסיסמה צריכה לכלול:</p>
        <ul aria-labelledby="password-rules">
          {rules.map((rule) => (
            <li key={rule}>{rule}</li>
          ))}
        </ul>
      </div>
      <Field id="password" name="password" type="password" label="סיסמה חדשה" required autoFocus autoComplete="new-password" className="ltr" />
      <Field id="again" name="again" type="password" label="הסיסמה החדשה שוב" required autoComplete="new-password" className="ltr" />
    </StepForm>
  );
}

/** `children` is the QR code, drawn on the server. */
export function ConnectAppForm({ link, secret, children }: { link: string; secret: string; children: ReactNode }) {
  const [copied, setCopied] = useState<"yes" | "no">();
  const copy = () =>
    navigator.clipboard.writeText(secret).then(
      () => setCopied("yes"),
      () => setCopied("no"),
    );
  return (
    <StepForm action={connectApp} submit="חיבור וכניסה">
      <div className={styles.setup}>
        {children}
        <a href={link} className={styles.appLink}>
          פתיחה באפליקציה
        </a>
        <p className={styles.keyLabel} id="setup-key">
          או העתיקו את המפתח לאפליקציה:
        </p>
        <code dir="ltr" className={styles.key} aria-labelledby="setup-key">
          {secret}
        </code>
        <Button variant="secondary" onClick={copy}>
          העתקת המפתח
        </Button>
        <p role="status" className={styles.copied}>
          {copied === "yes" && "המפתח הועתק."}
          {copied === "no" && "ההעתקה לא הצליחה. סמנו את המפתח והעתיקו אותו."}
        </p>
      </div>
      <CodeField />
    </StepForm>
  );
}

export function CodeForm() {
  return (
    <StepForm action={sendCode} submit="כניסה">
      <CodeField autoFocus />
    </StepForm>
  );
}
