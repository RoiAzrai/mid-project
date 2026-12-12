import { Logo } from "../../../components/Illustrations";
import { ASSISTANT_MESSAGES } from "../../../lib/assistant";
import styles from "./assistant.module.css";

/** Who you are talking to: the round mark, the name, one line about it, and the small unsaved notice. */
export function ChatHeader() {
  return (
    <>
      <header className={styles.header}>
        <Logo size={40} />
        <div>
          <h1>Togepy</h1>
          <p className={styles.tagline}>{ASSISTANT_MESSAGES.tagline}</p>
        </div>
      </header>
      <p className={styles.notice}>{ASSISTANT_MESSAGES.unsaved}</p>
    </>
  );
}
