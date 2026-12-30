"use client";

import Link from "next/link";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";

import { Alert } from "../../../components/Alert";
import { BriefIcon, PatientPageIcon } from "../../../components/ChatIcons";
import buttonStyles from "../../../components/Button.module.css";
import { Composer } from "../../../components/Composer";
import { MissingSummaries } from "../../../components/MissingSummaries";
import { EmptyState } from "../../../components/EmptyState";
import { ReadyQuestions } from "../../../components/ReadyQuestions";
import { Thinking } from "../../../components/Thinking";
import { TogepySprout } from "../../../components/TogepySprout";
import {
  ASSISTANT_MESSAGES,
  MESSAGE_MAX_CHARS,
  startsGroup,
  type AssistantAnswer,
} from "../../../lib/assistant";
import { takeHandoff, takeSwitched } from "../../../lib/assistant-handoff";
import { SUGGESTION_LABEL } from "../../../lib/brief";
import { READY_QUESTIONS } from "../../../lib/ready-questions";
import { withLocalDates } from "../../../lib/time";
import { useSpeechInput } from "../../../lib/useSpeechInput";
import { followVisualViewport } from "../../../lib/viewport";
import { BriefText } from "../patients/[id]/BriefSection";
import shared from "../patients/[id]/patient.module.css";
import reminderStyles from "../reminder.module.css";
import styles from "./assistant.module.css";
import { isNearEnd, newestPosition } from "./conversation";
import { useConversation } from "./ConversationProvider";

/** The chat. A failed message goes back into the input, so sending again is the retry. The conversation is
 * held by the therapist layout (ConversationProvider), so it is here again after another screen. */
export function AssistantChat({ maxMessages, owner }: { maxMessages: number; owner: string }) {
  const conversation = useConversation();
  // Before anything is read: another therapist never sees what was here.
  conversation.claim(owner);
  const { turns, draft, waiting, error } = useSyncExternalStore(conversation.subscribe, conversation.getState, conversation.getState);
  /** The chat was emptied for this therapist: said until something is asked. */
  const [switched, setSwitched] = useState(false);
  /** Scrolled up, away from the last line. */
  const [away, setAway] = useState(false);
  /** The chat window: it scrolls, the page does not. */
  const list = useRef<HTMLDivElement>(null);
  const latest = useRef<HTMLLIElement>(null);
  const seen = useRef<number | null>(null);
  const dictation = useSpeechInput({ setDraft: conversation.setDraft, maxChars: MESSAGE_MAX_CHARS });
  /** The window's size at its last scroll, and where this screen itself last put it. */
  const size = useRef<string | null>(null);
  const placed = useRef<number | null>(null);

  function place({ top, atEnd }: { top: number; atEnd: boolean }) {
    const box = list.current;
    if (!box) return;
    box.scrollTop = top;
    placed.current = box.scrollTop;
    conversation.saveScroll({ ...conversation.scroll(), top: box.scrollTop, atEnd });
    setAway(!atEnd);
  }

  const toEnd = () => place({ top: list.current?.scrollHeight ?? 0, atEnd: true });

  useEffect(() => {
    const box = list.current;
    if (!box) return;
    const mounted = seen.current !== null;
    const before = seen.current ?? conversation.scroll().shown ?? turns.length;
    seen.current = turns.length;
    conversation.saveScroll({ ...conversation.scroll(), shown: turns.length });
    // Back on this screen: where the therapist left it.
    if (!mounted && !conversation.scroll().atEnd) {
      box.scrollTop = conversation.scroll().top;
      setAway(true);
      return;
    }
    // Nothing said yet: the introduction is read from its top.
    if (turns.length === 0) {
      box.scrollTop = 0;
      setAway(false);
      return;
    }
    // Scrolled up: nothing moves, and the arrow leads down. (A send or a brief request puts it at the end.)
    if (!conversation.scroll().atEnd) return;
    // Nothing new: what was just placed stays.
    if (mounted && turns.length === before && !waiting) return;
    const answered = turns.length > before && turns[turns.length - 1]?.role === "assistant";
    // The newest answer takes the focus, so it is announced and the keyboard user is next to it.
    if (answered) latest.current?.focus({ preventScroll: true });
    place(newestPosition(box, answered ? latest.current : null));
  }, [turns, waiting]);

  // The window gets shorter (keyboard, an alert): a chat that was at its end stays there.
  useEffect(() => {
    const box = list.current;
    if (!box || typeof ResizeObserver === "undefined") return;
    const watch = new ResizeObserver(() => {
      size.current = `${box.clientWidth}x${box.clientHeight}`;
      if (conversation.getState().turns.length > 0 && conversation.scroll().atEnd) box.scrollTop = box.scrollHeight;
    });
    watch.observe(box);
    return () => watch.disconnect();
  }, []);

  useEffect(() => {
    if (typeof window === "undefined") return;
    return followVisualViewport(window, document.documentElement);
  }, []);

  // A message from the home page continues this conversation. Taking it clears it, so
  // a second mount (React strict mode), a reload or the back button finds nothing to send.
  useEffect(() => {
    const first = takeHandoff(owner);
    if (takeSwitched()) setSwitched(true);
    if (first) conversation.ask(first.trim(), maxMessages);
  }, []);

  function onScroll(event: { currentTarget: HTMLDivElement }) {
    const box = event.currentTarget;
    const now = `${box.clientWidth}x${box.clientHeight}`;
    const resized = size.current !== null && size.current !== now;
    size.current = now;
    // The keyboard or a rotation moved it, not the therapist: a chat that was at its end stays there.
    if (resized) {
      if (conversation.scroll().atEnd) box.scrollTop = box.scrollHeight;
      return;
    }
    // This screen's own move: it already knows where it is.
    if (box.scrollTop === placed.current) return;
    placed.current = null;
    const atEnd = isNearEnd(box);
    conversation.saveScroll({ ...conversation.scroll(), top: box.scrollTop, atEnd });
    setAway(!atEnd);
  }

  /** `keep` stays in the input: a ready question does not replace what was typed. */
  function submit(content: string, keep = "") {
    if (!content || waiting) return;
    dictation.cancel();
    conversation.send(content, maxMessages, keep);
  }

  const notice = error ?? (switched && turns.length === 0 && !waiting ? ASSISTANT_MESSAGES.switched : null);
  const newestReply = turns.map((turn) => turn.role).lastIndexOf("assistant");

  return (
    <section className={`${shared.card} ${styles.chat}`} aria-label="שיחה עם Togepy" data-chat-screen>
      <div className={styles.window}>
        <div ref={list} className={styles.scroller} onScroll={onScroll}>
          <div role="log">
            {turns.length === 0 && (
              <>
                {/* First, so a short window shows it without scrolling. */}
                <p className={styles.unsaved}>{ASSISTANT_MESSAGES.unsaved}</p>
                <div className={styles.intro}>
                  <EmptyState art>{ASSISTANT_MESSAGES.intro}</EmptyState>
                </div>
              </>
            )}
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
                      {!mine && <span className={styles.mark}>{groupStart || turn.answer?.brief ? <TogepySprout size={40} blink={at === newestReply} /> : <span className={styles.markSpace} aria-hidden="true" />}</span>}
                      <div className={`${styles.bubble}${turn.answer?.brief ? ` ${styles.wide}` : ""}`}>
                        <span className="visually-hidden">{mine ? "אני" : "Togepy"}</span>
                        {/* Plain text only: a reply is never read as HTML. */}
                        <p dir="auto" className={shared.text}>
                          {mine ? turn.content : withLocalDates(turn.content)}
                        </p>
                        {turn.answer && <Attached answer={turn.answer} waiting={waiting} onBrief={conversation.brief} />}
                      </div>
                    </li>
                  );
                })}
              </ol>
            )}
          </div>
          {waiting && <Thinking label={ASSISTANT_MESSAGES.thinking} />}
        </div>
      </div>
      {notice && <Alert tone="danger">{notice}</Alert>}
      {/* Always there, just above the input. The arrow stands beside them, so it covers no message. */}
      <div className={styles.tray}>
        <ReadyQuestions className={styles.questions} questions={READY_QUESTIONS} onAsk={(question) => submit(question, draft)} disabled={waiting} />
        {away && turns.length > 0 && (
          <button type="button" className={styles.latest} onClick={toEnd} aria-label={ASSISTANT_MESSAGES.latest} title={ASSISTANT_MESSAGES.latest}>
            <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
              <path d="M12 5v14M6 13l6 6 6-6" />
            </svg>
          </button>
        )}
      </div>
      <label htmlFor="assistant-message" className="visually-hidden">
        ההודעה שלך
      </label>
      <Composer
        id="assistant-message"
        className={styles.compose}
        value={draft}
        onChange={conversation.setDraft}
        onSend={() => submit(draft.trim())}
        maxLength={MESSAGE_MAX_CHARS}
        dictation={dictation}
        waiting={waiting}
        announceBusy
        sendLabel="שליחת ההודעה"
      />
    </section>
  );
}

/** What came with a reply: the saved brief, the handbook sources and the next actions. Togepy saves no summary: the
 * brief is only shown, and a meeting without a summary is a link to the page where the therapist writes it. */
function Attached({ answer, waiting, onBrief }: { answer: AssistantAnswer; waiting: boolean; onBrief: (patientId: string, name: string) => void }) {
  const { brief, patientId, handbookSources, patients, missingSummaries } = answer;
  // The attached brief has its own link.
  const others = patients.filter((patient) => !(brief && patient.patientId === patientId));
  return (
    <>
      {brief && (
        <div className={styles.brief}>
          <h2 className={shared.title}>תקציר לפני פגישה</h2>
          <BriefText brief={brief} noteIds={[]} notesPage={patientId ? `/therapist/patients/${patientId}` : undefined} />
          {patientId && (
            <div className={styles.actionRow}>
              <Link href={`/therapist/patients/${patientId}`} prefetch={false} className={`${buttonStyles.button} ${buttonStyles.secondary} ${reminderStyles.open} ${styles.action}`}>
                <span className={styles.actionLabel}>לדף המטופל/ת</span>
              </Link>
            </div>
          )}
        </div>
      )}
      {missingSummaries.length > 0 && <MissingSummaries items={missingSummaries} label="פגישות ללא סיכום" />}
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
        <NextActions key={patient.patientId} {...patient} waiting={waiting} onBrief={onBrief} />
      ))}
    </>
  );
}

/** One compact row per patient: the name, then the patient page and a brief. The brief is written here, in the
 * chat, for the id of the listed patient. */
function NextActions({ patientId, name, waiting, onBrief }: { patientId: string; name: string; waiting: boolean; onBrief: (patientId: string, name: string) => void }) {
  return (
    <div className={styles.patientRow}>
      <span className={styles.patientName} title={name}>
        {name}
      </span>
      <div className={styles.patientActions}>
        <Link href={`/therapist/patients/${patientId}`} prefetch={false} aria-label={`לדף של ${name}`} title={`לדף של ${name}`} className={styles.miniAction}>
          <PatientPageIcon />
        </Link>
        <button type="button" className={styles.miniAction} disabled={waiting} aria-label={`הכנת תקציר ל${name}`} title={`הכנת תקציר ל${name}`} onClick={() => onBrief(patientId, name)}>
          <BriefIcon />
        </button>
      </div>
    </div>
  );
}
