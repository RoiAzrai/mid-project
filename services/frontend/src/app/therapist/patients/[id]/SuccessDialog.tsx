"use client";

import { useRef } from "react";

import { Button } from "../../../../components/Button";
import styles from "./patient.module.css";

/**
 * Says that an action succeeded, and stays until the user closes it: אישור or Escape, nothing else.
 * Both end in the dialog's close event, so onDone runs once the page behind is usable again.
 */
export function SuccessDialog({ message, onDone }: { message: string; onDone: () => void }) {
  const dialog = useRef<HTMLDialogElement | null>(null);

  function show(node: HTMLDialogElement | null) {
    if (!node || dialog.current === node) return;
    dialog.current = node;
    node.showModal();
    node.querySelector("button")?.focus();
  }

  return (
    <dialog ref={show} className={styles.dialog} aria-labelledby="success-title" onClose={onDone}>
      <p id="success-title" className={styles.dialogText}>
        {message}
      </p>
      <Button onClick={() => dialog.current?.close()}>אישור</Button>
    </dialog>
  );
}
