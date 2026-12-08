import { getConfig } from "../lib/config";
import styles from "./Shell.module.css";

/** Says plainly, on every screen, that this is the dev login with invented data. */
export function DevBand() {
  if (getConfig().APP_ENV !== "dev") return null;
  return <p className={styles.devBand}>סביבת פיתוח: משתמשים ונתונים בדויים</p>;
}
