"use client";

import { useEffect, useRef } from "react";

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
};

/**
 * A file picker in Hebrew: the browser's own button speaks the browser's language. The input is only
 * hidden from view, so it is still reached with Tab and opened with Enter or Space. Empty: a dashed card
 * to tap. Chosen: the name, the size and a button to take it away. `disabled` dims it (a file going up).
 * Used for the recording of a session and for a medical source.
 */
export function FileField({ id, label, accept, disabled, file, onSelect, error }: Props) {
  const input = useRef<HTMLInputElement>(null);
  // After a remove, or a file that went up, the same file can be chosen again.
  useEffect(() => {
    if (!file && input.current) input.current.value = "";
  }, [file]);

  return (
    <div className={styles.field} data-disabled={disabled}>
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
        onChange={(event) => onSelect(event.target.files?.[0] ?? null)}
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
          <Button variant="secondary" onClick={() => onSelect(null)} disabled={disabled}>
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
            סוגי קבצים: <bdi dir="ltr">{accept.split(",").join(", ")}</bdi>
          </span>
        </label>
      )}
      {error && <Alert tone="danger">{error}</Alert>}
    </div>
  );
}
