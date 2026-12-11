import { getConfig } from "../lib/config";
import styles from "./TestTag.module.css";

export const TEST_TAG_TEXT = "טסט";
export const TEST_TAG_NOTE = "סביבת פיתוח: משתמשים ונתונים בדויים";

/** A small fixed tag on every screen in dev, so nobody takes this for production. */
export function TestTag() {
  if (getConfig().APP_ENV !== "dev") return null;
  return (
    <p role="note" className={styles.tag} title={TEST_TAG_NOTE} aria-label={TEST_TAG_NOTE}>
      {TEST_TAG_TEXT}
    </p>
  );
}
