import styles from "./SendHint.module.css";

/** The keys are left-to-right code spans, so the Hebrew around them keeps its order. */
export function SendHint({ id }: { id?: string }) {
  return (
    <p id={id} className={styles.hint}>
      <bdi dir="ltr">
        <code>Enter</code>
      </bdi>{" "}
      לשליחה,{" "}
      <bdi dir="ltr">
        <code>Shift+Enter</code>
      </bdi>{" "}
      לשורה חדשה
    </p>
  );
}
