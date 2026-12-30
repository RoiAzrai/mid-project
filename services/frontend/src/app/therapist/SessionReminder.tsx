"use client";

// The reminder before the next appointment: the check that finds it, and its card. TogepyBubble puts the card beside
// the bubble, in the open window, or at the top of the chat page.
import { useEffect, useRef, useState, useSyncExternalStore } from "react";

import { Button } from "../../components/Button";
import { useBriefPending } from "../../lib/brief-pending";
import { appointmentKey, readChoice, reminderPhase, saveChoice, SNOOZE_MINUTES, snoozeFrom, timeLeftText, type Choice, type NextSession } from "../../lib/reminder";
import { msUntilNextMinute } from "../../lib/time";
import { useConversation } from "./assistant/ConversationProvider";
import { nextSessionAction } from "./reminder-actions";
import styles from "./reminder.module.css";

export type Reminder = {
  session: NextSession;
  minutes: number;
  canSnooze: boolean;
  /** A brief from today exists: it is shown, and none is written. */
  saved: boolean;
  onWritten: () => void;
  /** Another session is in progress: only the dot, until the therapist asks for the card. */
  quiet: boolean;
  /** This showing of the card: another one after a snooze. */
  key: string;
  choose: (next: Choice) => void;
};

/**
 * The appointment to remind about now, or null. It checks on every new minute and when the tab is returned to; a
 * failed check shows nothing. `owner`: the therapist these screens were rendered for. `holdsName`: a patient's name
 * is shown apart from the conversation, so the session is checked for it too.
 */
export function useReminder(owner: string, holdsName: boolean): Reminder | null {
  const [session, setSession] = useState<NextSession | null>(null);
  const [now, setNow] = useState(0);
  const conversation = useConversation();
  /** The last choice made here, for a browser that refuses storage. */
  const [chosen, setChosen] = useState<{ key: string; choice: Choice } | null>(null);
  /** Patients whose brief the card had written: saved, also before the next check says so, and after "new chat".
   * Held here and not in the card, which moves into the window when it opens. */
  const [written, setWritten] = useState<{ patientId: string; at: number } | null>(null);
  /** When the check began whose answer is shown: what was written later it does not know. */
  const [asked, setAsked] = useState(0);
  /** When the server last said the session is still the owner's. A snooze and the quiet time are over only by this
   * clock, so a hidden name never comes back before a check. */
  const [confirmed, setConfirmed] = useState(0);
  const checkNow = useRef(() => {});
  const held = useRef(false);
  held.current = holdsName || session !== null;
  const snooze = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    let checking = false;
    const check = () => {
      const began = Date.now();
      setNow(began);
      void conversation.recover(owner);
      // Not behind the action below, which waits for a pending answer: another therapist is found at once.
      void conversation.verify(held.current).then((cleared) => {
        if (cleared) setSession(null);
      });
      if (checking) return; // the last one still waits, behind a long request
      checking = true;
      void nextSessionAction(owner)
        .then(async (result) => {
          if (!result.ok) {
            if (!result.changed) return;
            // Another therapist is logged in: the card and the conversation go at once.
            setSession(null);
            return conversation.switched(result.owner);
          }
          // Another therapist may have logged in while this was on its way: as in the chat, nothing of a reply
          // is shown before the server says the session is still the owner's.
          if (result.session && !(await conversation.confirm())) return setSession(null);
          setSession(result.session);
          setAsked(began);
          setNow(Date.now());
          setConfirmed(Date.now());
        })
        // The request itself failed, which is also how an expired session looks: hide, and ask again.
        .catch(() => setSession(null))
        .finally(() => {
          checking = false;
        });
    };
    checkNow.current = check;
    const everyMinute = () => {
      timer = setTimeout(everyMinute, msUntilNextMinute(Date.now()));
      check();
    };
    everyMinute();
    // Back on this tab: another therapist may have logged in meanwhile, so it does not wait for the minute.
    const back = () => {
      if (document.visibilityState === "visible") check();
    };
    const listen = typeof window !== "undefined" && typeof document !== "undefined";
    if (listen) {
      document.addEventListener("visibilitychange", back);
      window.addEventListener("focus", back);
    }
    return () => {
      clearTimeout(timer);
      clearTimeout(snooze.current);
      if (!listen) return;
      document.removeEventListener("visibilitychange", back);
      window.removeEventListener("focus", back);
    };
  }, []);

  // A brief of this patient was written, here or on their page: ask again, so none is written twice.
  const pending = useBriefPending(session?.patientId ?? "");
  const waited = useRef(false);
  useEffect(() => {
    if (waited.current && !pending) checkNow.current();
    waited.current = pending;
  }, [pending]);

  if (!session) return null;
  const key = appointmentKey(session);
  const choice = readChoice(session) ?? (chosen?.key === key ? chosen.choice : null);
  const phase = reminderPhase(session, choice, now);
  if (!phase || (choice && "until" in choice && confirmed < choice.until)) return null;
  return {
    session,
    ...phase,
    saved: session.briefToday || (written?.patientId === session.patientId && written.at >= asked),
    onWritten: () => setWritten({ patientId: session.patientId, at: Date.now() }),
    quiet: session.quietUntil !== null && confirmed < session.quietUntil,
    key: `${key}:${choice && "until" in choice ? choice.until : ""}`,
    choose(next) {
      saveChoice(session, next);
      setChosen({ key, choice: next });
      setNow(Date.now());
      if (!("until" in next)) return;
      // On time, not at the next whole minute.
      clearTimeout(snooze.current);
      snooze.current = setTimeout(async () => {
        if (!(await conversation.confirm())) return setSession(null);
        setNow(Date.now());
        setConfirmed(Date.now());
      }, next.until - Date.now());
    },
  };
}

/** "בעוד 10 דקות"; one minute has its own word. */
const inText = (minutes: number) => `בעוד ${timeLeftText(minutes)}`;

/** What a screen reader says once when the card appears. Without the minutes, or it would speak every minute. */
export function reminderText({ session, minutes }: Reminder): string {
  return `תזכורת: פגישה${session.name ? ` עם ${session.name}` : ""}, ${minutes > 60 ? `ב${session.date}, ` : ""}בשעה ${session.time}`;
}

/** Who, when, and what to do. It blocks nothing and takes no focus. `onChat`: open the window; not
 * given where the chat is on the screen already. */
export function ReminderCard({ reminder, onChat, slim = false }: { reminder: Reminder; onChat?: () => void; slim?: boolean }) {
  const { session, minutes, canSnooze, saved, onWritten, choose } = reminder;
  const conversation = useConversation();
  const { waiting, turns } = useSyncExternalStore(conversation.subscribe, conversation.getState, conversation.getState);
  /** Written now anywhere in this tab, also on the patient's own page. */
  const pending = useBriefPending(session.patientId);
  const at = turns.map((turn) => (turn.answer?.brief ? turn.answer.patientId : null)).lastIndexOf(session.patientId);
  const inChat = at !== -1;

  function brief() {
    if (inChat) conversation.saveScroll({ ...conversation.scroll(), turn: at });
    onChat?.();
    if (!inChat) conversation.brief(session.patientId, session.name ?? undefined, onWritten, saved);
  }

  return (
    <aside className={slim ? `${styles.card} ${styles.slim}` : styles.card} aria-label="תזכורת לפני פגישה">
      <div className={styles.text}>
        <p className={styles.when}>{inText(minutes)}</p>
        <p className={styles.who}>
          {session.name ? <bdi className={styles.name}>{session.name}</bdi> : "הפגישה הבאה"}
          {" · "}
          {minutes > 60 && `${session.date}, `}
          <bdi dir="ltr">{session.time}</bdi>
        </p>
      </div>
      <div className={styles.actions}>
        {/* Waiting: another request would be a second model call. In the chat already: it is only shown. */}
        <Button className={styles.action} disabled={inChat ? !onChat : waiting || pending} onClick={brief}>
          {inChat ? "התקציר בצ'אט" : saved ? "הצגת התקציר" : "הכנת תקציר"}
        </Button>
        {canSnooze && (
          <Button variant="secondary" className={styles.action} onClick={() => choose(snoozeFrom(Date.now()))}>
            הזכר לי עוד {SNOOZE_MINUTES} דק׳
          </Button>
        )}
        <Button variant="quiet" className={styles.close} aria-label="סגירת התזכורת" title="סגירת התזכורת" onClick={() => choose({ closed: true })}>
          <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true" focusable="false">
            <path d="M18 6 6 18M6 6l12 12" />
          </svg>
        </Button>
      </div>
    </aside>
  );
}
