"use client";

import { useEffect, useRef, useState, type DragEvent } from "react";

import { fileSizeText } from "../lib/file-size";
import { Alert } from "./Alert";
import { Button } from "./Button";
import styles from "./FileField.module.css";

type Props = {
  /** Ties the visible card to the hidden input, so a click on the card opens the picker. One per field on the page. */
  id: string;
  label: string;
  accept: string;
  disabled: boolean;
  file: File | null;
  onSelect: (file: File | null) => void;
  /** A problem with the file itself, shown under the card. */
  error?: string | null;
  /** Said when a dropped file's extension is not in `accept`. */
  badTypeMessage?: string;
  /** Extra rule for a dropped file (size, empty): a message to refuse it, or null. The picker's own checks stay with the form. */
  checkFile?: (file: File) => string | null;
};

/** The extension of a name, as ".pdf" in lower case. */
const extensionOf = (name: string): string => (name.lastIndexOf(".") >= 0 ? name.slice(name.lastIndexOf(".")).toLowerCase() : "");

/** The accept list shown as words: ".md,.txt" becomes "MD, TXT". Always left to right, inside its own bdi. */
export const acceptText = (accept: string): string =>
  accept
    .split(",")
    .map((part) => part.trim().replace(/^\./, "").toUpperCase())
    .join(", ");

/**
 * A file picker in Hebrew: the browser's own button speaks the browser's language. The input is only
 * hidden from view, so it is still reached with Tab and opened with Enter or Space. Empty: a dashed card
 * to tap. Chosen: the name, the size and a button to take it away. `disabled` dims it (a file going up).
 * A file can also be dropped on it: the first one only, checked against `accept` (by extension) and `checkFile`,
 * then put into the real input so a normal submit still sends it. A refused file changes nothing.
 * Used for the recording of a session and for a medical source.
 */
export function FileField({ id, label, accept, disabled, file, onSelect, error, badTypeMessage = "סוג הקובץ לא נתמך.", checkFile }: Props) {
  const input = useRef<HTMLInputElement>(null);
  const depth = useRef(0); // dragenter/dragleave also fire for the children of the card
  const [dragging, setDragging] = useState(false);
  const [dropError, setDropError] = useState<string | null>(null);
  // After a remove, or a file that went up, the same file can be chosen again.
  useEffect(() => {
    if (!file && input.current) input.current.value = "";
  }, [file]);

  const hasFiles = (event: DragEvent) => Array.from(event.dataTransfer?.types ?? []).includes("Files");

  function enter(event: DragEvent) {
    if (!hasFiles(event)) return;
    event.preventDefault();
    depth.current += 1;
    if (!disabled) setDragging(true);
  }

  function over(event: DragEvent) {
    if (!hasFiles(event)) return;
    event.preventDefault(); // without it the browser would open the file
  }

  function leave(event: DragEvent) {
    if (!hasFiles(event)) return;
    depth.current = Math.max(0, depth.current - 1);
    if (depth.current === 0) setDragging(false);
  }

  function drop(event: DragEvent) {
    if (!hasFiles(event)) return;
    event.preventDefault();
    depth.current = 0;
    setDragging(false);
    const dropped = event.dataTransfer?.files?.[0];
    if (disabled || !dropped) return;
    const allowed = accept.split(",").map((part) => part.trim().toLowerCase());
    const problem = allowed.includes(extensionOf(dropped.name)) ? (checkFile?.(dropped) ?? null) : badTypeMessage;
    if (problem !== null) return setDropError(problem);
    setDropError(null);
    if (input.current && typeof DataTransfer !== "undefined") {
      const transfer = new DataTransfer();
      transfer.items.add(dropped);
      input.current.files = transfer.files;
    }
    onSelect(dropped);
  }

  return (
    <div
      className={styles.field}
      data-disabled={disabled}
      data-dragging={dragging}
      onDragEnter={enter}
      onDragOver={over}
      onDragLeave={leave}
      onDrop={drop}
    >
      <span className={styles.label}>{label}</span>
      <input
        type="file"
        id={id}
        ref={input}
        className="visually-hidden"
        accept={accept}
        disabled={disabled}
        tabIndex={file ? -1 : undefined}
        aria-label={label}
        onChange={(event) => {
          setDropError(null);
          onSelect(event.target.files?.[0] ?? null);
        }}
      />
      {file ? (
        <div className={styles.chosen}>
          <svg className={styles.icon} viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
            <path d="M6 3h8l5 5v13H6zM14 3v5h5" />
          </svg>
          <span className={styles.file}>
            <bdi dir="ltr" className={styles.name}>
              {file.name}
            </bdi>
            <span className={styles.size}>
              <bdi dir="ltr">{fileSizeText(file.size)}</bdi>
            </span>
          </span>
          <Button
            variant="secondary"
            onClick={() => {
              setDropError(null);
              onSelect(null);
            }}
            disabled={disabled}
          >
            הסרת הקובץ
          </Button>
        </div>
      ) : (
        <label htmlFor={id} className={styles.drop}>
          <svg className={styles.icon} viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
            <path d="M12 16V5M7.5 9.5 12 5l4.5 4.5M5 19h14" />
          </svg>
          <span className={styles.title}>בחירת קובץ</span>
          <span className={styles.none}>לא נבחר קובץ</span>
          <span className={styles.formats}>
            סוגי קבצים: <bdi dir="ltr">{acceptText(accept)}</bdi>
          </span>
          <span className={styles.formats}>אפשר גם לגרור קובץ לכאן</span>
        </label>
      )}
      {/* Polite: says which file is chosen. A problem is announced by the alert below. */}
      <p className="visually-hidden" role="status">
        {file ? `נבחר הקובץ ${file.name}, ${fileSizeText(file.size)}` : ""}
      </p>
      {(error ?? dropError) && <Alert tone="danger">{error ?? dropError}</Alert>}
    </div>
  );
}
