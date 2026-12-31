"use client";

import { useActionState, useEffect } from "react";

import { Alert } from "../../components/Alert";
import { Field } from "../../components/Field";
import { SubmitButton } from "../../components/SubmitButton";
import { clearSwitched } from "../../lib/assistant-handoff";
import { messageFor } from "../../lib/messages.he";
import { login, type LoginState } from "./actions";
import styles from "./login.module.css";

/** One form for every user. The server finds the role; there is nothing to choose here. */
export function LoginForm({ error }: { error?: LoginState["error"] }) {
  const [state, action] = useActionState<LoginState, FormData>(login, { error });
  useEffect(clearSwitched, []);
  return (
    <form action={action} className={styles.form} aria-describedby={state.error ? "login-error" : undefined}>
      <Field
        id="username"
        name="username"
        label="שם משתמש"
        required
        autoComplete="username"
        autoCapitalize="none"
        spellCheck={false}
        defaultValue={state.username}
        className="ltr"
      />
      <Field id="password" name="password" type="password" label="סיסמה" required autoComplete="current-password" className="ltr" />
      {state.error && <Alert id="login-error">{messageFor(state.error)}</Alert>}
      <SubmitButton>כניסה</SubmitButton>
    </form>
  );
}
