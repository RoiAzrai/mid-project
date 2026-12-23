import styles from "./Thinking.module.css";
import { TogepySprout } from "./TogepySprout";

/** Togepy is answering: three dots in a bubble of its own. The words are for a screen reader only. */
export function Thinking({ label }: { label: string }) {
  return (
    <div role="status" className={styles.thinking}>
      <span className="visually-hidden">{label}</span>
      <span className={styles.bubble} aria-hidden="true">
        <i />
        <i />
        <i />
      </span>
      <TogepySprout size={40} hop />
    </div>
  );
}
