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
import { takeSwitched } from "../../../lib/assistant-handoff";
import { SUGGESTION_LABEL } from "../../../lib/brief";
import { READY_QUESTIONS, withPatient } from "../../../lib/ready-questions";
import { withLocalDates } from "../../../lib/time";
import { useSpeechInput } from "../../../lib/useSpeechInput";
import { followVisualViewport } from "../../../lib/viewport";
import { BriefText } from "../patients/[id]/BriefSection";
import shared from "../patients/[id]/patient.module.css";
import styles from "./assistant.module.css";
import { isNearEnd, newestPosition } from "./conversation";
import { useConversation } from "./ConversationProvider";

/** The chat. A failed message goes back into the input, so sending again is the retry. The conversation is
 * held by the therapist layout (ConversationProvider), so it is here again after another screen. `floating`: in the
 * window over another screen (TogepyBubble), which must not be scrolled, resized or lose the focus. `about`: the patient
 * whose name goes with a typed question. `page`: whose page is open behind the window, also with `about` removed. */
export function AssistantChat({ maxMessages, owner, floating = false, questions = READY_QUESTIONS, labels, about, page = null }: { maxMessages: number; owner: string; floating?: boolean; questions?: readonly string[]; labels?: readonly string[]; about?: { name: string; onRemove: () => void }; page?: string | null }) {
  const conversation = useConversation();
  // Before anything is read: another therapist never sees what was here. The page says who is logged in; the window
  // is part of the layout, which may be older, and is not shown at all to anyone else.
  if (!floating) conversation.claim(owner);
  const { turns, draft, waiting, error, askedOn } = useSyncExternalStore(conversation.subscribe, conversation.getState, conversation.getState);
  /** The chat was emptied for this therapist: said until something is asked. */
  const [switched, setSwitched] = useState(false);
  /** Scrolled up, away from the last line. */
  const [away, setAway] = useState(false);
  /** The chat window: it scrolls, the page does not. */
  const chat = useRef<HTMLElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const latest = useRef<HTMLLIElement>(null);
  const seen = useRef<number | null>(null);
  const named = (question: string) => (about ? withPatient(question, about.name) : question);
  /** What may be typed: the name takes its room too. A draft from another screen may be longer already. */
  const room = MESSAGE_MAX_CHARS - (named(draft).length - draft.length);
  const tooLong = draft.length > room;
  const dictation = useSpeechInput({ setDraft: conversation.setDraft, maxChars: room });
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
    // Asked for one message (the reminder's brief): it opens there.
    const { turn: wanted, ...rest } = conversation.scroll();
    const target = wanted === undefined ? null : box.querySelectorAll("[data-role]")[wanted];
    conversation.saveScroll(rest);
    if (target) return place(newestPosition(box, target));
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
    // Not while the therapist works on the page beside the window.
    const at = answered && floating ? document.activeElement : null;
    if (answered && (!at || at === document.body || chat.current?.contains(at))) latest.current?.focus({ preventScroll: true });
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
    if (floating || typeof window === "undefined") return;
    return followVisualViewport(window, document.documentElement);
  }, []);

  useEffect(() => {
    if (takeSwitched()) setSwitched(true);
  }, []);

  // What comes while this is on the screen is seen, so the bubble gets no badge for it.
  useEffect(() => conversation.watch(), []);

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

  function ask(question: string) {
    // In the window the tapped question goes away: the focus stays in the chat, from where the answer takes it.
    if (floating) chat.current?.focus({ preventScroll: true });
    submit(question, draft);
  }

  /** `keep` stays in the input: a ready question does not replace what was typed. */
  function submit(content: string, keep = "") {
    if (!content || waiting) return;
    dictation.cancel();
    conversation.send(content, maxMessages, keep, page);
  }

  const notice = (tooLong ? ASSISTANT_MESSAGES.tooLongWithName : error) ?? (switched && turns.length === 0 && !waiting ? ASSISTANT_MESSAGES.switched : null);
  const newestReply = turns.map((turn) => turn.role).lastIndexOf("assistant");
  // In the window they make way for the conversation once a question is sent, until another patient's page is opened.
  const chips = !floating || askedOn === undefined || (page !== null && page !== askedOn);
  const arrow = away && turns.length > 0;

  return (
    <section ref={chat} tabIndex={floating ? -1 : undefined} className={`${shared.card} ${styles.chat}`} aria-label="שיחה עם Togepy" data-chat-screen={floating ? undefined : true}>
      <div className={styles.window}>
        <div ref={list} className={styles.scroller} onScroll={onScroll}>
          <div role="log">
            {turns.length === 0 && (
              <div className={styles.intro}>
                <EmptyState art>{ASSISTANT_MESSAGES.intro}</EmptyState>
              </div>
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
      {/* Just above the input. The arrow stands beside the questions, so it covers no message. */}
      {(chips || arrow) && (
        <div className={styles.tray}>
          {chips && <ReadyQuestions className={styles.questions} questions={questions} labels={labels} onAsk={ask} disabled={waiting} />}
          {arrow && (
            <button type="button" className={styles.latest} onClick={toEnd} aria-label={ASSISTANT_MESSAGES.latest} title={ASSISTANT_MESSAGES.latest}>
              <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
                <path d="M12 5v14M6 13l6 6 6-6" />
              </svg>
            </button>
          )}
        </div>
      )}
      {about && (
        <div className={styles.about} data-about="">
          <span>
            על: <bdi>{about.name}</bdi>
          </span>
          <button type="button" aria-label={`הסרת ${about.name} מהשאלה`} title="הסרת השם מהשאלה" onClick={about.onRemove}>
            <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden="true" focusable="false">
              <path d="M18 6 6 18M6 6l12 12" />
            </svg>
          </button>
        </div>
      )}
      <label htmlFor="assistant-message" className="visually-hidden">
        ההודעה שלך
      </label>
      <Composer
        id="assistant-message"
        className={styles.compose}
        value={draft}
        onChange={conversation.setDraft}
        onSend={() => draft.trim() && !tooLong && submit(named(draft.trim()))}
        maxLength={room}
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
              <Link href={`/therapist/patients/${patientId}`} prefetch={false} className={`${buttonStyles.button} ${buttonStyles.secondary} ${styles.action}`}>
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
