"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

import { Alert } from "../../components/Alert";
import { ReadyQuestions } from "../../components/ReadyQuestions";
import { SendButton } from "../../components/SendButton";
import { putHandoff } from "../../lib/assistant-handoff";
import { MESSAGE_MAX_CHARS } from "../../lib/assistant";
import { READY_QUESTIONS } from "../../lib/ready-questions";
import { isSendKey } from "../../lib/send-key";
import styles from "./home.module.css";

export const ASSISTANT_PATH = "/therapist/assistant";
export const HANDOFF_FAILED = "לא הצלחנו להעביר את ההודעה לעוזר. אפשר לפתוח את העוזר מתפריט הניווט ולכתוב שם.";

/** The home page sends nothing itself: the message goes to the assistant screen, which sends it. */
export function AskAssistant() {
  const router = useRouter();
  const [draft, setDraft] = useState("");
  const [failed, setFailed] = useState(false);

  /** Opens the assistant screen, a new chat, with this as its first message. */
  function ask(content: string) {
    if (!putHandoff(content)) return setFailed(true);
    router.push(ASSISTANT_PATH);
  }

  function send() {
    const content = draft.trim();
    if (content) ask(content);
  }

  return (
    <section className={styles.ask} aria-label="שאלה ל-Togepy">
      <label htmlFor="ask-assistant" className={styles.askLabel}>
        Togepy, העוזר האישי
      </label>
      <div className={styles.askBox}>
        <textarea
          id="ask-assistant"
          className={styles.askArea}
          dir="auto"
          rows={1}
          maxLength={MESSAGE_MAX_CHARS}
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (!isSendKey(event)) return;
            event.preventDefault();
            send();
          }}
        />
        <SendButton onClick={send} aria-label="שליחה" title="שליחה" />
      </div>
      <ReadyQuestions questions={READY_QUESTIONS} onAsk={ask} />
      {failed && <Alert tone="danger">{HANDOFF_FAILED}</Alert>}
    </section>
  );
}
