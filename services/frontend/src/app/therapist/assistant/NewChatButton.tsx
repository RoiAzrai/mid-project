"use client";

import { useSyncExternalStore } from "react";

import { Button } from "../../../components/Button";
import { ASSISTANT_MESSAGES } from "../../../lib/assistant";
import styles from "./assistant.module.css";
import { useConversation } from "./ConversationProvider";

/** "שיחה חדשה", in the chat header. Shown only when there is a conversation to clear. */
export function NewChatButton() {
  const conversation = useConversation();
  const { turns, waiting } = useSyncExternalStore(conversation.subscribe, conversation.getState, conversation.getState);
  if (turns.length === 0 && !waiting) return null;
  return (
    <Button variant="secondary" className={styles.newChat} onClick={conversation.reset} disabled={waiting}>
      {ASSISTANT_MESSAGES.newChat}
    </Button>
  );
}

/** The short notice, in the header once something was said. An empty chat says it in full itself. */
export function UnsavedNote() {
  const conversation = useConversation();
  const { turns } = useSyncExternalStore(conversation.subscribe, conversation.getState, conversation.getState);
  return turns.length === 0 ? null : <p className={styles.notice}>{ASSISTANT_MESSAGES.unsavedShort}</p>;
}
