import styles from "./FileField.module.css";

type Props = {
  label: string;
  accept: string;
  disabled: boolean;
  file: File | null;
  onSelect: (file: File | null) => void;
};

/**
 * A file picker in Hebrew: the browser's own button speaks the browser's language. The input is only
 * hidden from view, so it is still reached with Tab and opened with Enter or Space.
 */
export function FileField({ label, accept, disabled, file, onSelect }: Props) {
  return (
    <label className={styles.field}>
      <span className={styles.label}>{label}</span>
      <span className={styles.row}>
        <input type="file" className="visually-hidden" accept={accept} disabled={disabled} onChange={(event) => onSelect(event.target.files?.[0] ?? null)} />
        <span className={styles.button} aria-hidden="true">
          בחירת קובץ
        </span>
        <span className={styles.name}>{file ? <bdi dir="ltr">{file.name}</bdi> : "לא נבחר קובץ"}</span>
      </span>
    </label>
  );
}
