"use client";

import { unstable_rethrow } from "next/navigation";
import { startTransition, useEffect, useRef, useState } from "react";

import { Alert } from "../../../components/Alert";
import { Button } from "../../../components/Button";
import buttonStyles from "../../../components/Button.module.css";
import { EmptyState } from "../../../components/EmptyState";
import { Logo } from "../../../components/Illustrations";
import { ReadyQuestions } from "../../../components/ReadyQuestions";
import { Spinner } from "../../../components/Spinner";
import { Thinking } from "../../../components/Thinking";
import {
  ASSISTANT_MESSAGES,
  MESSAGE_MAX_CHARS,
  recentMessages,
  startsGroup,
  type AssistantAnswer,
  type ChatMessage,
} from "../../../lib/assistant";
import { takeHandoff } from "../../../lib/assistant-handoff";
import { BRIEF_MESSAGES, briefViewText, SUGGESTION_LABEL } from "../../../lib/brief";
import { READY_QUESTIONS } from "../../../lib/ready-questions";
import { putBriefRequest } from "../../../lib/reminder";
import { isSendKey } from "../../../lib/send-key";
import { BriefText } from "../patients/[id]/BriefSection";
import { NoteForm } from "../patients/[id]/new/NoteForm";
import shared from "../patients/[id]/patient.module.css";
import reminderStyles from "../reminder.module.css";
import { sendMessageAction } from "./actions";
import styles from "./assistant.module.css";

type Turn = ChatMessage & { answer?: AssistantAnswer };

/** The chat. A failed message goes back into the input, so sending again is the retry. */
export function AssistantChat({ maxMessages }: { maxMessages: number }) {
  const [turns, setTurns] = useState<Turn[]>([]);
  const [draft, setDraft] = useState("");
  const [waiting, setWaiting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Set at once, unlike the state: a second click before the next render does nothing.
  const running = useRef(false);
  // The newest answer takes the focus and starts at the top of the view, so it is read from its first line.
  const latest = useRef<HTMLLIElement>(null);
  // The input grows with what is typed, up to the height the style allows, then it scrolls.
  const area = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    const box = area.current;
    if (!box) return;
    box.style.blockSize = "auto";
    // The border is outside scrollHeight: without it the box is a hair too short and shows a scrollbar.
    box.style.blockSize = `${box.scrollHeight + box.offsetHeight - box.clientHeight}px`;
  }, [draft]);
  useEffect(() => {
    if (turns[turns.length - 1]?.role !== "assistant") return;
    latest.current?.focus({ preventScroll: true });
    latest.current?.scrollIntoView({ block: "start" });
  }, [turns]);

  // A message from the home page is the first one of this conversation. Taking it clears it, so
  // a second mount (React strict mode), a reload or the back button finds nothing to send.
  useEffect(() => {
    const first = takeHandoff();
    if (first) submit(first.trim());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function send() {
    submit(draft.trim());
  }

  /** `keep` stays in the input: a ready question does not replace what was typed. */
  function submit(content: string, keep = "") {
    if (!content || running.current) return;
    running.current = true;
    const asked: Turn[] = [...turns, { role: "user", content }];
    const takeBack = (message: string) => {
      setTurns(turns);
      setDraft(keep || content);
      setError(message);
    };
    setTurns(asked);
    setDraft(keep);
    setError(null);
    setWaiting(true);
    // Not inside a transition: a long wait would hold back navigation.
    void sendMessageAction(recentMessages(asked, maxMessages))
      .then((result) => {
        if (!result.ok) return takeBack(result.message);
        setTurns([...asked, { role: "assistant", content: result.answer.reply, answer: result.answer }]);
      })
      .catch((failure) => {
        try {
          unstable_rethrow(failure);
        } catch (redirect) {
          // A redirect to /login (401) has to reach Next's boundary.
          startTransition(() => {
            throw redirect;
          });
          return;
        }
        takeBack(ASSISTANT_MESSAGES.failed);
      })
      .finally(() => {
        running.current = false;
        setWaiting(false);
      });
  }

  return (
    <section className={`${shared.card} ${styles.chat}`} aria-label="שיחה עם Togepy">
      <div role="log">
        {turns.length === 0 && <EmptyState art>{ASSISTANT_MESSAGES.intro}</EmptyState>}
        {turns.length > 0 && (
          <ol className={styles.turns}>
            {turns.map((turn, at) => {
              const mine = turn.role === "user";
              const groupStart = startsGroup(turns, at);
              return (
                <li
                  key={at}
                  ref={at === turns.length - 1 ? latest : undefined}
                  tabIndex={turn.role === "assistant" ? -1 : undefined}
                  data-role={turn.role}
                  className={`${styles.turn} ${styles[turn.role]}${groupStart ? ` ${styles.groupStart}` : ""}`}
                >
                  {/* The round mark stands next to the first bubble of a Togepy group; later ones leave its room empty. */}
                  {!mine && (groupStart ? <Logo size={32} /> : <span className={styles.markSpace} aria-hidden="true" />)}
                  <div className={`${styles.bubble}${turn.answer?.brief ? ` ${styles.wide}` : ""}`}>
                    <span className="visually-hidden">{mine ? "אני" : "Togepy"}</span>
                    {/* Plain text only: a reply is never read as HTML. */}
                    <p dir="auto" className={shared.text}>
                      {turn.content}
                    </p>
                    {turn.answer && <Attached answer={turn.answer} at={at} />}
                  </div>
                </li>
              );
            })}
          </ol>
        )}
      </div>
      {waiting && <Thinking label={ASSISTANT_MESSAGES.thinking} note={ASSISTANT_MESSAGES.slow} />}
      {error && <Alert tone="danger">{error}</Alert>}
      {/* Only at the start: once there is a conversation, the chips would be in the way. */}
      {turns.length === 0 && <ReadyQuestions questions={READY_QUESTIONS} onAsk={(question) => submit(question, draft)} disabled={waiting} />}
      <div className={styles.compose}>
        <label htmlFor="assistant-message" className="visually-hidden">
          ההודעה שלך
        </label>
        <textarea
          id="assistant-message"
          ref={area}
          className={styles.input}
          dir="auto"
          rows={1}
          maxLength={MESSAGE_MAX_CHARS}
          readOnly={waiting}
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (!isSendKey(event)) return;
            event.preventDefault();
            send();
          }}
        />
        <Button className={styles.send} onClick={send} disabled={waiting} aria-busy={waiting} aria-label="שליחת ההודעה">
          {waiting ? (
            <Spinner size="sm" decorative />
          ) : (
            <svg className={styles.sendIcon} viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
              <path d="M21 3 10 14M21 3l-7 18-4-7-7-4z" />
            </svg>
          )}
        </Button>
      </div>
    </section>
  );
}

/** What came with a reply: the saved brief, the handbook sources and the next actions. */
function Attached({ answer, at }: { answer: AssistantAnswer; at: number }) {
  const { brief, patientId, handbookSources, patients } = answer;
  // The attached brief has its own link and actions.
  const others = patients.filter((patient) => !(brief && patient.patientId === patientId));
  const [editing, setEditing] = useState(false);
  const [saved, setSaved] = useState(false);
  const formTitle = `save-brief-${at}`;
  return (
    <>
      {brief && (
        <div className={styles.brief}>
          <h2 className={shared.title}>תקציר לפני פגישה</h2>
          <BriefText brief={brief} noteIds={[]} notesPage={patientId ? `/therapist/patients/${patientId}` : undefined} />
          {patientId && (
            <div className={styles.actionRow}>
              {/* The therapist saves it with the patient page's form: the assistant writes nothing. */}
              {brief.sentences.length > 0 && !editing && !saved && (
                <Button variant="secondary" className={styles.action} onClick={() => setEditing(true)}>
                  <span className={styles.actionLabel}>שמור כסיכום</span>
                </Button>
              )}
              {/* A new tab: leaving the page would lose the conversation, which is not stored. */}
              <a href={`/therapist/patients/${patientId}`} target="_blank" rel="noopener" className={`${buttonStyles.button} ${buttonStyles.secondary} ${reminderStyles.open} ${styles.action}`}>
                <span className={styles.actionLabel}>לדף המטופל/ת</span>
              </a>
            </div>
          )}
          {patientId && editing && (
            <div className={styles.saveForm}>
              <h3 id={formTitle} className={shared.label}>
                שמירת התקציר כסיכום
              </h3>
              <NoteForm
                patientId={patientId}
                initialText={briefViewText(brief)}
                fromBrief
                labelledBy={formTitle}
                onSaved={() => {
                  setEditing(false);
                  setSaved(true);
                }}
                onCancel={() => setEditing(false)}
              />
            </div>
          )}
          {saved && (
            <p role="status" className={shared.note}>
              {BRIEF_MESSAGES.savedInChat}
            </p>
          )}
        </div>
      )}
      {handbookSources.length > 0 && (
        <aside className={shared.suggestions} aria-label={SUGGESTION_LABEL}>
          <p className={shared.label}>{SUGGESTION_LABEL}</p>
          <div className={shared.sources}>
            {handbookSources.map((source, index) => (
              <span key={index} className={shared.chip}>
                {source}
              </span>
            ))}
          </div>
        </aside>
      )}
      {others.map((patient) => (
        <NextActions key={patient.patientId} {...patient} />
      ))}
    </>
  );
}

/** A patient's page, or the same page asked to prepare a brief. New tabs, to keep the conversation. */
function NextActions({ patientId, name }: { patientId: string; name: string }) {
  const href = `/therapist/patients/${patientId}`;
  return (
    <div className={styles.actionRow}>
      <a href={href} target="_blank" rel="noopener" title={`לדף של ${name}`} className={`${buttonStyles.button} ${buttonStyles.secondary} ${reminderStyles.open} ${styles.action}`}>
        <span className={styles.actionLabel}>לדף של {name}</span>
      </a>
      <a
        href={href}
        target="_blank"
        rel="noopener"
        className={`${buttonStyles.button} ${buttonStyles.secondary} ${reminderStyles.open} ${styles.action}`}
        aria-label={`הכנת תקציר ל${name}`}
        title={`הכנת תקציר ל${name}`}
        onClick={() => putBriefRequest(patientId, "create")}
      >
        <span className={styles.actionLabel}>הכנת תקציר</span>
      </a>
    </div>
  );
}
