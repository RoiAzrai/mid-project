"use client";

import { useRef, type ReactNode } from "react";

import { Button } from "./Button";
import styles from "./ConfirmDialog.module.css";

type Props = {
  title: string;
  children: ReactNode;
  confirmLabel: string;
  onConfirm: () => void;
  /** "חזרה" and Escape. Nothing is sent. */
  onBack: () => void;
};

const TITLE_ID = "confirm-dialog-title";

/**
 * A modal that asks before an action. It is rendered only while open: it focuses "חזרה" (the safe
 * choice) and gives the focus back to the button that opened it when it goes away.
 */
export function ConfirmDialog({ title, children, confirmLabel, onConfirm, onBack }: Props) {
  const opener = useRef<HTMLElement | null>(null);

  function show(node: HTMLDialogElement | null) {
    if (!node) return;
    opener.current = document.activeElement as HTMLElement | null;
    if (!node.open) node.showModal();
    node.querySelector<HTMLElement>("[data-back]")?.focus();
    const back = opener.current;
    return () => {
      if (back?.isConnected) back.focus();
    };
  }

  return (
    <dialog
      ref={show}
      role="dialog"
      aria-modal="true"
      aria-labelledby={TITLE_ID}
      className={styles.dialog}
      onCancel={(event) => {
        event.preventDefault(); // Escape goes through onBack, like the button
        onBack();
      }}
    >
      <h2 id={TITLE_ID} className={styles.title}>
        {title}
      </h2>
      <div className={styles.body}>{children}</div>
      <div className={styles.actions}>
        <Button onClick={onConfirm}>{confirmLabel}</Button>
        <Button variant="secondary" onClick={onBack} data-back="">
          חזרה
        </Button>
      </div>
    </dialog>
  );
}
