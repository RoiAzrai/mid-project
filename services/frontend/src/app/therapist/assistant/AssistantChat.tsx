"use client";

import { unstable_rethrow, useRouter } from "next/navigation";
import { startTransition, useEffect, useRef, useState } from "react";

import { Alert } from "../../../components/Alert";
import { Button } from "../../../components/Button";
import { BriefIcon, PatientPageIcon } from "../../../components/ChatIcons";
import buttonStyles from "../../../components/Button.module.css";
import { Composer } from "../../../components/Composer";
import { MissingSummaries } from "../../../components/MissingSummaries";
import { EmptyState } from "../../../components/EmptyState";
import { Logo } from "../../../components/Illustrations";
import { ReadyQuestions } from "../../../components/ReadyQuestions";
import { Thinking } from "../../../components/Thinking";
import {
  ASSISTANT_MESSAGES,
  MESSAGE_MAX_CHARS,
  newSessionId,
  PROPOSAL_MESSAGES,
  recentMessages,
  startsGroup,
  type AssistantAnswer,
  type ChatMessage,
} from "../../../lib/assistant";
import { takeHandoff } from "../../../lib/assistant-handoff";
import { BRIEF_MESSAGES, briefViewText, SUGGESTION_LABEL } from "../../../lib/brief";
import { READY_QUESTIONS } from "../../../lib/ready-questions";
import { putBriefRequest } from "../../../lib/reminder";
import { useSpeechInput } from "../../../lib/useSpeechInput";
import { BriefText } from "../patients/[id]/BriefSection";
import { NoteForm } from "../patients/[id]/new/NoteForm";
import shared from "../patients/[id]/patient.module.css";
import reminderStyles from "../reminder.module.css";
import { cancelActionAction, confirmActionAction, sendMessageAction } from "./actions";
import styles from "./assistant.module.css";

type Turn = ChatMessage & { answer?: AssistantAnswer };

/** The chat. A failed message goes back into the input, so sending again is the retry. */
export function AssistantChat({ maxMessages }: { maxMessages: number }) {
  const [turns, setTurns] = useState<Turn[]>([]);
  const [draft, setDraft] = useState("");
  const [waiting, setWaiting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // One id for this conversation, made with the first message. A proposal is confirmed only with the id it was made under.
  const session = useRef<string | null>(null);
  // Set at once, unlike the state: a second click before the next render does nothing.
  const running = useRef(false);
  // The newest answer takes the focus and starts at the top of the view, so it is read from its first line.
  const latest = useRef<HTMLLIElement>(null);
  // The input grows with what is typed, up to the height the style allows, then it scrolls.
  const area = useRef<HTMLTextAreaElement>(null);
  // The whole chat: a "write a summary" button scrolls to its end, where the sent message and the wait show.
  const chat = useRef<HTMLElement>(null);
  const dictation = useSpeechInput({ setDraft, maxChars: MESSAGE_MAX_CHARS });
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

  /**
   * `keep` stays in the input: a ready question does not replace what was typed. True when the message was sent.
   * `settled` hears whether a reply came; not after a redirect to /login.
   */
  function submit(content: string, keep = "", settled?: (ok: boolean) => void): boolean {
    if (!content || running.current) return false;
    running.current = true;
    dictation.cancel();
    const sessionId = (session.current ??= newSessionId());
    const asked: Turn[] = [...turns, { role: "user", content }];
    const takeBack = (message: string) => {
      settled?.(false);
      setTurns(turns);
      setDraft(keep || content);
      setError(message);
    };
    setTurns(asked);
    setDraft(keep);
    setError(null);
    setWaiting(true);
    // Not inside a transition: a long wait would hold back navigation.
    void sendMessageAction(recentMessages(asked, maxMessages), sessionId)
      .then((result) => {
        if (!result.ok) return takeBack(result.message);
        settled?.(true);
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
    return true;
  }

  /** A "write a summary" button: sent like a typed message, then the chat's end comes into view after the next paint. */
  function askForSummary(question: string, settled: (ok: boolean) => void): boolean {
    if (!submit(question, draft, settled)) return false;
    const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
    requestAnimationFrame(() => chat.current?.scrollIntoView({ block: "end", behavior: still ? "instant" : "smooth" }));
    return true;
  }

  return (
    <section ref={chat} className={`${shared.card} ${styles.chat}`} aria-label="שיחה עם Togepy">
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
                  {!mine && <span className={styles.mark}>{groupStart ? <Logo size={32} /> : <span className={styles.markSpace} aria-hidden="true" />}</span>}
                  <div className={`${styles.bubble}${turn.answer?.brief ? ` ${styles.wide}` : ""}`}>
                    <span className="visually-hidden">{mine ? "אני" : "Togepy"}</span>
                    {/* Plain text only: a reply is never read as HTML. */}
                    <p dir="auto" className={shared.text}>
                      {turn.content}
                    </p>
                    {turn.answer && (
                      <Attached answer={turn.answer} at={at} sessionId={session.current ?? ""} onAsk={askForSummary} busy={waiting} />
                    )}
                  </div>
                </li>
              );
            })}
          </ol>
        )}
      </div>
      {waiting && <Thinking label={ASSISTANT_MESSAGES.thinking} note={ASSISTANT_MESSAGES.slow} />}
      {error && <Alert tone="danger">{error}</Alert>}
      {/* Always there, in one row just above the input. */}
      <ReadyQuestions questions={READY_QUESTIONS} onAsk={(question) => submit(question, draft)} disabled={waiting} />
      <label htmlFor="assistant-message" className="visually-hidden">
        ההודעה שלך
      </label>
      <Composer
        id="assistant-message"
        areaRef={area}
        className={styles.compose}
        value={draft}
        onChange={setDraft}
        onSend={send}
        maxLength={MESSAGE_MAX_CHARS}
        dictation={dictation}
        waiting={waiting}
        announceBusy
        sendLabel="שליחת ההודעה"
      />
    </section>
  );
}

/** What came with a reply: the saved brief, the handbook sources and the next actions. */
function Attached({
  answer,
  at,
  sessionId,
  onAsk,
  busy,
}: {
  answer: AssistantAnswer;
  at: number;
  sessionId: string;
  onAsk: (question: string, settled: (ok: boolean) => void) => boolean;
  busy: boolean;
}) {
  const { brief, patientId, handbookSources, patients, proposal, missingSummaries } = answer;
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
      {proposal && <ProposalCard proposal={proposal} sessionId={sessionId} />}
      {missingSummaries.length > 0 && <MissingSummaries items={missingSummaries} onAsk={onAsk} busy={busy} label="פגישות ללא סיכום" />}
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

/** One compact row per patient: the name, then the patient page and a brief. New tabs, to keep the conversation. */
function NextActions({ patientId, name }: { patientId: string; name: string }) {
  const href = `/therapist/patients/${patientId}`;
  return (
    <div className={styles.patientRow}>
      <span className={styles.patientName} title={name}>
        {name}
      </span>
      <div className={styles.patientActions}>
        <a href={href} target="_blank" rel="noopener" aria-label={`לדף של ${name}`} title={`לדף של ${name}`} className={styles.miniAction}>
          <PatientPageIcon />
        </a>
        <a
          href={href}
          target="_blank"
          rel="noopener"
          className={styles.miniAction}
          aria-label={`הכנת תקציר ל${name}`}
          title={`הכנת תקציר ל${name}`}
          onClick={() => putBriefRequest(patientId, "create")}
        >
          <BriefIcon />
        </a>
      </div>
    </div>
  );
}

/**
 * What the assistant proposes to save, as plain text with the whole text to be saved. Only the
 * Confirm button saves it; a message in the chat never does. A click turns both buttons off and shows
 * a pending label; when the request ends, in any way, the buttons are removed and only the status message
 * stays: a proposal runs at most once, and a failed one is asked for again in the chat.
 */
function ProposalCard({ proposal, sessionId }: { proposal: NonNullable<AssistantAnswer["proposal"]>; sessionId: string }) {
  const router = useRouter();
  const [outcome, setOutcome] = useState<{ ok: boolean; message: string; saved: boolean } | null>(null);
  // Which button was pressed while its request is pending.
  const [pending, setPending] = useState<"confirm" | "cancel" | null>(null);
  // Set at once, unlike the state: a second click before the next render does nothing.
  const clicked = useRef(false);
  // The buttons disappear with the answer: the focus goes to the status message, not to the page body.
  const message = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (outcome) message.current?.focus({ preventScroll: true });
  }, [outcome]);

  /** `lost` is shown when the answer never came back: for a confirm the save may have happened. */
  function press(which: "confirm" | "cancel", lost: string) {
    if (clicked.current) return;
    clicked.current = true;
    setPending(which);
    const confirming = which === "confirm";
    void (confirming ? confirmActionAction : cancelActionAction)(proposal.proposalId, sessionId)
      .then((result) => {
        setOutcome({ ...result, saved: confirming && result.ok });
        // The saved summary is in the patient's list and in "Patients and summaries": the page reads it again.
        if (result.ok && confirming) router.refresh();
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
        setOutcome({ ok: false, message: lost, saved: false });
      })
      .finally(() => setPending(null));
  }

  return (
    <div className={styles.brief}>
      {/* Plain text only, line breaks kept: what is shown here is exactly what is saved. */}
      <p dir="auto" className={shared.text}>
        {proposal.cardText}
      </p>
      {/* Gone for good after any final state: no retry on the same card. */}
      {!outcome && (
        <div className={styles.actionRow}>
          <Button className={styles.action} busy={pending === "confirm"} disabled={pending !== null} onClick={() => press("confirm", PROPOSAL_MESSAGES.unknown)}>
            <span className={styles.actionLabel}>{pending === "confirm" ? PROPOSAL_MESSAGES.confirming : PROPOSAL_MESSAGES.confirm}</span>
          </Button>
          <Button
            variant="secondary"
            className={styles.action}
            busy={pending === "cancel"}
            disabled={pending !== null}
            onClick={() => press("cancel", PROPOSAL_MESSAGES.failed)}
          >
            <span className={styles.actionLabel}>{pending === "cancel" ? PROPOSAL_MESSAGES.cancelling : PROPOSAL_MESSAGES.cancel}</span>
          </Button>
        </div>
      )}
      {/* The region is there before the message, so a screen reader announces it. */}
      <div aria-live="polite">
        {outcome && (
          <p ref={message} tabIndex={-1} role={outcome.ok ? "status" : "alert"} className={`${shared.note} ${styles.outcome}${outcome.saved ? ` ${styles.saved}` : ""}`}>
            {outcome.message}
          </p>
        )}
      </div>
    </div>
  );
}
