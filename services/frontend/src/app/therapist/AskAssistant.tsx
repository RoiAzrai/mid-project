"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

import { Alert } from "../../components/Alert";
import { Button } from "../../components/Button";
import { SendHint } from "../../components/SendHint";
import { putHandoff } from "../../lib/assistant-handoff";
import { MESSAGE_MAX_CHARS } from "../../lib/assistant";
import { isSendKey } from "../../lib/send-key";
import styles from "./home.module.css";

export const ASSISTANT_PATH = "/therapist/assistant";
export const HANDOFF_FAILED = "לא הצלחנו להעביר את ההודעה לעוזר. אפשר לפתוח את העוזר מתפריט הניווט ולכתוב שם.";

/** The home page sends nothing itself: the message goes to the assistant screen, which sends it. */
export function AskAssistant() {
  const router = useRouter();
  const [draft, setDraft] = useState("");
  const [failed, setFailed] = useState(false);

  function send() {
    const content = draft.trim();
    if (!content) return;
    if (!putHandoff(content)) return setFailed(true);
    router.push(ASSISTANT_PATH);
  }

  return (
    <section className={styles.ask} aria-label="שאלה לעוזר האישי">
      <label htmlFor="ask-assistant" className={styles.askLabel}>
        שאל את העוזר האישי
      </label>
      <textarea
        id="ask-assistant"
        className={styles.askArea}
        dir="auto"
        rows={2}
        maxLength={MESSAGE_MAX_CHARS}
        value={draft}
        aria-describedby="ask-assistant-hint"
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={(event) => {
          if (!isSendKey(event)) return;
          event.preventDefault();
          send();
        }}
      />
      {failed && <Alert tone="danger">{HANDOFF_FAILED}</Alert>}
      <div className={styles.askActions}>
        <Button onClick={send}>שליחה לעוזר</Button>
        <SendHint id="ask-assistant-hint" />
      </div>
    </section>
  );
}
