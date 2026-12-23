import { TogepySprout } from "../../../components/TogepySprout";
import styles from "./assistant.module.css";
import { NewChatButton, UnsavedNote } from "./NewChatButton";

/** Who you are talking to, in one row: the round mark, the name, the short unsaved notice and "new chat". */
export function ChatHeader() {
  return (
    <header className={styles.header}>
      <TogepySprout size={40} blink />
      <h1>Togepy</h1>
      <UnsavedNote />
      <NewChatButton />
    </header>
  );
}
