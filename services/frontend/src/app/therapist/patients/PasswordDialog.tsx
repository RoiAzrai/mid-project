"use client";

import { useRef, useState } from "react";

import { Button } from "../../../components/Button";
import dialogStyles from "../../../components/ConfirmDialog.module.css";
import type { ShownLogin } from "../../../lib/patient-login";
import styles from "./logins.module.css";

/** Shows a temporary password, once. Only "סגירה" closes it: a slip of Escape would lose the password. */
export function PasswordDialog({ login, onClose }: { login: ShownLogin; onClose: () => void }) {
  const [copied, setCopied] = useState<"yes" | "no">();
  const dialog = useRef<HTMLDialogElement | null>(null);

  function show(node: HTMLDialogElement | null) {
    if (!node || dialog.current === node) return;
    dialog.current = node;
    node.showModal();
    node.querySelector("button")?.focus();
  }

  const copy = () =>
    navigator.clipboard.writeText(login.password).then(
      () => setCopied("yes"),
      () => setCopied("no"),
    );

  return (
    <dialog ref={show} className={dialogStyles.dialog} aria-labelledby="password-title" onCancel={(event) => event.preventDefault()}>
      <h2 id="password-title" className={dialogStyles.title}>
        סיסמה זמנית
      </h2>
      <div className={dialogStyles.body}>
        <p>הסיסמה מוצגת פעם אחת בלבד. מסרו אותה למטופל/ת עם שם המשתמש.</p>
        <dl className={styles.credentials}>
          <dt>שם משתמש</dt>
          <dd dir="ltr">{login.username}</dd>
          <dt>סיסמה זמנית</dt>
          <dd dir="ltr">{login.password}</dd>
        </dl>
        <p>בכניסה הראשונה בוחרים סיסמה חדשה ומחברים אפליקציית אימות.</p>
        <p role="status" className={styles.copied}>
          {copied === "yes" && "הסיסמה הועתקה."}
          {copied === "no" && "ההעתקה לא הצליחה. סמנו את הסיסמה והעתיקו אותה."}
        </p>
      </div>
      <div className={dialogStyles.actions}>
        <Button onClick={copy}>העתקת הסיסמה</Button>
        <Button variant="secondary" onClick={onClose}>
          סגירה
        </Button>
      </div>
    </dialog>
  );
}
