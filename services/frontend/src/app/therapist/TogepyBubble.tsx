"use client";

// The floating Togepy on every therapist screen: the bubble, its badge, the reminder card and the chat window. The
// conversation is the one of the chat page (ConversationProvider). On that page only the reminder is shown, at its top.
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode, type RefObject } from "react";

import { TogepySprout } from "../../components/TogepySprout";
import { PATIENT_LABELS, patientQuestions, READY_LABELS, READY_QUESTIONS } from "../../lib/ready-questions";
import { followVisibleArea } from "../../lib/viewport";
import { AssistantChat } from "./assistant/AssistantChat";
import { CHAT_PATH, useConversation } from "./assistant/ConversationProvider";
import { NewChatButton } from "./assistant/NewChatButton";
import styles from "./bubble.module.css";
import { useCurrentPatient } from "./CurrentPatient";
import { ReminderCard, reminderText, useReminder } from "./SessionReminder";

const WINDOW_ID = "togepy-window";
const TITLE_ID = "togepy-window-title";
/** As in bubble.module.css: up to here the page behind is dimmed. */
const PHONE = "(max-width: 40rem)";

const countBriefs = (conversation: ReturnType<typeof useConversation>) => conversation.getState().turns.filter((turn) => turn.answer?.brief).length;

/** Longer than the closing animation (bubble.module.css), for a browser that never says it ended. */
const CLOSED_MS = 500;

/** Closing: a lifeless copy goes back into Togepy, so what closes is really gone at once (the microphone too).
 * Returns what takes the copy away before that. */
function goBack(box: HTMLElement | null): () => void {
  if (!box || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return () => {};
  const copy = box.cloneNode(true) as HTMLElement;
  copy.inert = true;
  copy.setAttribute("aria-hidden", "true");
  copy.removeAttribute("role");
  for (const node of [copy, ...copy.querySelectorAll("[id]")]) node.removeAttribute("id");
  copy.classList.add(styles.leaving);
  document.body.append(copy);
  const all = box.querySelectorAll("*");
  copy.querySelectorAll("*").forEach((node, at) => {
    if (all[at].scrollTop) node.scrollTop = all[at].scrollTop;
    if (node instanceof HTMLTextAreaElement) node.value = (all[at] as HTMLTextAreaElement).value;
  });
  const away = () => copy.remove();
  copy.addEventListener("animationend", (event) => event.target === copy && away());
  setTimeout(away, CLOSED_MS);
  return away;
}

/** The tail of the speech bubble, from the panel's rounded bottom corner down to Togepy: the same on both sides.
 * The first path is the panel's background, and covers its line across the mouth; the second, left open, carries
 * that line down around the tail. Its short ends lie on the panel's line, so the two meet in a whole corner. */
function Tail() {
  return (
    <svg className={styles.tail} data-tail="" viewBox="0 0 140 70" aria-hidden="true" focusable="false">
      {/* Half a pixel down (70 units are 18px), to the middle of the panel's line. */}
      <g transform="translate(0 1.944)">
        <path d="M0 0L1 -4H139L140 0L79 61Q70 70 61 61Z" stroke="none" />
        <path d="M-3 0H0L61 61Q70 70 79 61L140 0H143" fill="none" vectorEffect="non-scaling-stroke" />
      </g>
    </svg>
  );
}

/** `owner`: the therapist the layout was rendered for, as every screen in it. */
export function TogepyBubble({ owner, maxMessages }: { owner: string; maxMessages: number }) {
  const conversation = useConversation();
  const inChat = usePathname() === CHAT_PATH;
  const current = useSyncExternalStore(conversation.subscribe, conversation.owner, conversation.owner);
  const gone = useSyncExternalStore(conversation.subscribe, conversation.gone, conversation.gone);
  const unread = useSyncExternalStore(conversation.subscribe, conversation.unread, conversation.unread);
  const [open, setOpen] = useState(false);
  /** The showing of the reminder that was seen with the chat open: no badge for it. */
  const [seen, setSeen] = useState<string | null>(null);
  const bubble = useRef<HTMLButtonElement>(null);
  /** The reminder the therapist asked to see during a session. */
  const [revealed, setRevealed] = useState<string | null>(null);
  const panel = useRef<HTMLDivElement>(null);
  const beside = useRef<HTMLDivElement>(null);
  const copyAway = useRef(() => {});
  const patient = useCurrentPatient();
  const found = useReminder(owner, patient.open !== null);

  // A brief came into the chat: the page behind still offers to write it.
  const router = useRouter();
  const briefs = useSyncExternalStore(conversation.subscribe, () => countBriefs(conversation), () => 0);
  const known = useRef(briefs);
  useEffect(() => {
    if (briefs > known.current && !inChat) router.refresh();
    known.current = briefs;
  }, [briefs]);

  const mine = current === owner;
  // Nothing of a session that is over stays, not even for the closing animation.
  useEffect(() => {
    if (!mine || gone) copyAway.current();
    return () => copyAway.current();
  }, [mine, gone]);
  const shown = open && mine && !inChat;
  // Left for the chat page, or another therapist's: it does not open again by itself.
  if (open && !shown) setOpen(false);
  // Someone else is logged in, and these screens are not theirs (SessionGuard loads them again).
  if (!mine) return null;

  // The session is over: no name, whoever logs in next.
  const next = gone ? null : found;
  /** In a session: the dot alone, until the bubble is clicked. */
  const quiet = next !== null && next.quiet && revealed !== next.key;
  const reminder = quiet ? null : next;
  const about = gone ? null : patient.about;
  if (reminder && (shown || inChat) && seen !== reminder.key) setSeen(reminder.key);
  const news = quiet || (!shown && (unread || (reminder !== null && seen !== reminder.key)));

  function shrink(box: HTMLElement | null) {
    copyAway.current();
    copyAway.current = goBack(box);
  }

  function close() {
    shrink(panel.current);
    setOpen(false);
    // Escape pressed in a field of the page leaves the focus there.
    const at = bubble.current && document.activeElement;
    if (!at || at === document.body || panel.current?.contains(at)) bubble.current?.focus({ preventScroll: true });
  }

  /** The X of the patient chip, which goes with it: the focus stays in the window. */
  function onRemove() {
    patient.remove();
    panel.current?.focus({ preventScroll: true });
  }

  function press() {
    if (quiet) {
      setRevealed(next.key);
      setSeen(next.key);
    }
    if (shown) close();
    else if (!quiet) setOpen(true);
  }

  return (
    <>
      {/* Always on the page, so a screen reader announces the reminder when it appears. */}
      <div role="status" className="visually-hidden">
        {reminder && reminderText(reminder)}
      </div>
      {inChat ? (
        reminder && (
          <div className={styles.pageTop}>
            <ReminderCard reminder={reminder} slim />
          </div>
        )
      ) : (
        <>
          {shown && (
            <ChatWindow panel={panel} patient={about} onClose={close} reminder={reminder && <ReminderCard reminder={reminder} slim />}>
              {/* A session that ended starts the chat again, so a running dictation stops. */}
              <AssistantChat
                key={gone ? "over" : "on"}
                maxMessages={maxMessages}
                owner={owner}
                floating
                questions={about ? patientQuestions(about) : READY_QUESTIONS}
                labels={about ? PATIENT_LABELS : READY_LABELS}
                about={about ? { name: about, onRemove } : undefined}
                page={patient.open}
              />
            </ChatWindow>
          )}
          {reminder && !shown && (
            <div ref={beside} className={styles.beside}>
              <ReminderCard
                reminder={{
                  ...reminder,
                  choose(choice) {
                    shrink(beside.current);
                    reminder.choose(choice);
                  },
                }}
                onChat={() => setOpen(true)}
              />
              <Tail />
            </div>
          )}
          <button
            ref={bubble}
            type="button"
            data-togepy-bubble=""
            className={styles.bubble}
            aria-label={quiet ? "הצגת התזכורת לפגישה הבאה" : shown ? "סגירת הצ'אט עם Togepy" : `פתיחת הצ'אט עם Togepy${news ? ", יש עדכון חדש" : ""}`}
            aria-expanded={shown}
            aria-controls={shown ? WINDOW_ID : undefined}
            onClick={press}
          >
            <TogepySprout size={56} blink />
            {news && <span data-badge="" className={styles.badge} aria-hidden="true" />}
          </button>
        </>
      )}
    </>
  );
}

/** The window above the bubble. Not modal: on a wide screen the page stays usable. */
function ChatWindow({ panel, patient, reminder, onClose, children }: { panel: RefObject<HTMLDivElement | null>; patient: string | null; reminder: ReactNode; onClose: () => void; children: ReactNode }) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      // A dialog over the window has its own Escape, and so does a word being composed.
      if (event.key !== "Escape" || event.isComposing || document.querySelector("dialog[open]")) return;
      onClose();
    };
    document.addEventListener("keydown", onKey);
    const stopFollowing = followVisibleArea(window, document.documentElement);
    const box = panel.current;
    // A new answer may have taken the focus already. A touch screen would open its keyboard for the field.
    if (box && !box.contains(document.activeElement)) {
      const field = window.matchMedia("(hover: hover) and (pointer: fine)").matches ? box.querySelector("textarea") : null;
      (field ?? box).focus({ preventScroll: true });
    }
    return () => {
      document.removeEventListener("keydown", onKey);
      stopFollowing();
    };
  }, []);

  return (
    <>
      <div className={styles.backdrop} data-backdrop="" aria-hidden="true" onClick={onClose} />
      <div
        ref={panel}
        id={WINDOW_ID}
        role="dialog"
        aria-labelledby={TITLE_ID}
        tabIndex={-1}
        className={styles.window}
        // On a phone the page behind is dimmed: a link in the chat leads to it, so the window makes way.
        onClick={(event) => {
          if ((event.target as Element).closest("a[href]") && window.matchMedia(PHONE).matches) onClose();
        }}
      >
        <div className={styles.panel}>
          <header className={styles.header}>
            <TogepySprout size={32} blink />
            <h2 id={TITLE_ID}>Togepy</h2>
            <NewChatButton />
            <button type="button" className={styles.down} aria-label="סגירת הצ'אט" title="סגירת הצ'אט" onClick={onClose}>
              <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
                <path d="m6 9 6 6 6-6" />
              </svg>
            </button>
          </header>
          {patient && (
            <p className={styles.patient}>
              המטופל/ת בדף: <bdi>{patient}</bdi>
            </p>
          )}
          {reminder && <div className={styles.reminder}>{reminder}</div>}
          <div className={styles.chat}>{children}</div>
        </div>
        <Tail />
      </div>
    </>
  );
}
