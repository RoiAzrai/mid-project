"use client";

import { unstable_rethrow, useRouter } from "next/navigation";
import { startTransition, useEffect, useRef, useState } from "react";

import { Alert } from "../../../components/Alert";
import { Button } from "../../../components/Button";
import { BriefIcon, PatientPageIcon } from "../../../components/ChatIcons";
import buttonStyles from "../../../components/Button.module.css";
import { Composer } from "../../../components/Composer";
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

  /** `keep` stays in the input: a ready question does not replace what was typed. */
  function submit(content: string, keep = "") {
    if (!content || running.current) return;
    running.current = true;
    dictation.cancel();
    const sessionId = (session.current ??= newSessionId());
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
    void sendMessageAction(recentMessages(asked, maxMessages), sessionId)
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
                  {!mine && <span className={styles.mark}>{groupStart ? <Logo size={32} /> : <span className={styles.markSpace} aria-hidden="true" />}</span>}
                  <div className={`${styles.bubble}${turn.answer?.brief ? ` ${styles.wide}` : ""}`}>
                    <span className="visually-hidden">{mine ? "אני" : "Togepy"}</span>
                    {/* Plain text only: a reply is never read as HTML. */}
                    <p dir="auto" className={shared.text}>
                      {turn.content}
                    </p>
                    {turn.answer && <Attached answer={turn.answer} at={at} sessionId={session.current ?? ""} />}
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
function Attached({ answer, at, sessionId }: { answer: AssistantAnswer; at: number; sessionId: string }) {
  const { brief, patientId, handbookSources, patients, proposal } = answer;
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
 * Confirm button saves it; a message in the chat never does. After one click both buttons stay off:
 * a proposal runs at most once, and a failed one is asked for again in the chat.
 */
function ProposalCard({ proposal, sessionId }: { proposal: NonNullable<AssistantAnswer["proposal"]>; sessionId: string }) {
  const router = useRouter();
  const [outcome, setOutcome] = useState<{ ok: boolean; message: string } | null>(null);
  const [busy, setBusy] = useState(false);
  // Set at once, unlike the state: a second click before the next render does nothing.
  const clicked = useRef(false);

  /** `lost` is shown when the answer never came back: for a confirm the save may have happened. */
  function press(run: typeof confirmActionAction, refresh: boolean, lost: string) {
    if (clicked.current) return;
    clicked.current = true;
    setBusy(true);
    void run(proposal.proposalId, sessionId)
      .then((result) => {
        setOutcome(result);
        // The saved summary is in the patient's list and in "Patients and summaries": the page reads it again.
        if (result.ok && refresh) router.refresh();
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
        setOutcome({ ok: false, message: lost });
      })
      .finally(() => setBusy(false));
  }

  return (
    <div className={styles.brief}>
      {/* Plain text only, line breaks kept: what is shown here is exactly what is saved. */}
      <p dir="auto" className={shared.text}>
        {proposal.cardText}
      </p>
      <div className={styles.actionRow}>
        <Button className={styles.action} onClick={() => press(confirmActionAction, true, PROPOSAL_MESSAGES.unknown)} disabled={busy || outcome !== null}>
          <span className={styles.actionLabel}>{PROPOSAL_MESSAGES.confirm}</span>
        </Button>
        <Button variant="secondary" className={styles.action} onClick={() => press(cancelActionAction, false, PROPOSAL_MESSAGES.failed)} disabled={busy || outcome !== null}>
          <span className={styles.actionLabel}>{PROPOSAL_MESSAGES.cancel}</span>
        </Button>
      </div>
      {outcome && (
        <p role={outcome.ok ? "status" : "alert"} className={shared.note}>
          {outcome.message}
        </p>
      )}
    </div>
  );
}
