"use client";

import { usePathname } from "next/navigation";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";

import { Button } from "../../components/Button";
import buttonStyles from "../../components/Button.module.css";
import {
  appointmentKey,
  putBriefRequest,
  readChoice,
  reminderPhase,
  saveChoice,
  SECOND_REMINDER_MINUTES,
  timeLeftText,
  type Choice,
  type NextSession,
} from "../../lib/reminder";
import { msUntilNextMinute } from "../../lib/time";
import { useConversation } from "./assistant/ConversationProvider";
import { nextSessionAction } from "./reminder-actions";
import styles from "./reminder.module.css";

/** On the chat screen the brief is written into the conversation, under its one lock: nothing is left, and no
 * tab is opened. Other screens may hold unsaved input, so there the patient page opens in a new tab. */
function ChatBriefButton({ patientId, onShown }: { patientId: string; onShown: () => void }) {
  const conversation = useConversation();
  const { waiting } = useSyncExternalStore(conversation.subscribe, conversation.getState, conversation.getState);
  return (
    <Button className={styles.open} data-short="תקציר" disabled={waiting} onClick={() => conversation.brief(patientId, undefined, onShown)}>
      הכנת תקציר
    </Button>
  );
}

/**
 * A small card in the corner before the next appointment, on every therapist screen. It blocks
 * nothing and takes no focus. It checks on every new minute; a failed check shows nothing.
 */
export function SessionReminder() {
  const [session, setSession] = useState<NextSession | null>(null);
  const [now, setNow] = useState(0);
  const inChat = usePathname() === "/therapist/assistant";
  const conversation = useConversation();
  /** For the check below, which is set up once. */
  const onChat = useRef(inChat);
  onChat.current = inChat;
  /** Appointments whose brief this card put in the chat. Held here, in the therapist layout: it outlives the
   * screens and "new chat", and a reload forgets it. */
  const [written, setWritten] = useState<string[]>([]);
  /** The last choice made here, for a browser that refuses storage. */
  const [chosen, setChosen] = useState<{ key: string; choice: Choice } | null>(null);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    let checking = false;
    const check = () => {
      setNow(Date.now());
      timer = setTimeout(check, msUntilNextMinute(Date.now()));
      if (checking) return; // the last one still waits, behind a long request
      checking = true;
      void nextSessionAction()
        .then((result) => {
          if (!result.ok) return;
          setSession(result.session);
          setNow(Date.now());
        })
        // The request itself failed, which is also how an expired session looks: hide, and ask again.
        .catch(() => {
          setSession(null);
          // In the chat, patient text is on the screen. Elsewhere nothing is left: typed input could be lost.
          if (onChat.current) void conversation.verify();
        })
        .finally(() => {
          checking = false;
        });
    };
    check();
    return () => clearTimeout(timer);
  }, []);

  const key = session && appointmentKey(session);
  const choice = session && (readChoice(session) ?? (chosen?.key === key ? chosen.choice : null));
  const phase = session && reminderPhase(session, choice, now);
  // More than an hour ahead, the hour alone does not say which day.
  const far = phase !== null && phase.minutes > 60;

  function choose(next: Choice) {
    saveChoice(session!, next);
    setChosen({ key: key!, choice: next });
  }

  return (
    // Always on the page, so a screen reader announces the card when it appears.
    <div className={styles.corner}>
      <div role="status" className="visually-hidden">
        {session &&
          phase &&
          `תזכורת: ${phase.name === "soon" ? "הפגישה מתחילה בקרוב" : "פגישה בהמשך"}, ${far ? `ב${session.date}, ` : ""}בשעה ${session.time}`}
      </div>
      {session && phase && (
        <aside className={styles.card} aria-label="תזכורת לפני פגישה">
          <p
            className={styles.when}
            data-short={far ? `פגישה ב־${session.time} · ${session.date}` : `פגישה בעוד ${phase.minutes} דק׳ · ${session.time}`}
          >
            {far ? (
              <>
                הפגישה הבאה ב{session.date}, בשעה <bdi dir="ltr">{session.time}</bdi>, בעוד {timeLeftText(phase.minutes)}.
              </>
            ) : (
              <>
                הפגישה הבאה מתחילה {phase.minutes === 1 ? "בעוד דקה" : `בעוד ${phase.minutes} דקות`}, בשעה{" "}
                <bdi dir="ltr">{session.time}</bdi>.
              </>
            )}
          </p>
          <p>{session.briefToday ? "התקציר לפגישה כבר נוצר היום." : "רוצים להכין תקציר לפני הפגישה?"}</p>
          <div className={styles.actions}>
            {/* A brief from today is only shown, and the patient page does that. */}
            {written.includes(key!) ? (
              <Button className={styles.open} disabled>
                התקציר בצ'אט
              </Button>
            ) : inChat && !session.briefToday ? (
              <ChatBriefButton patientId={session.patientId} onShown={() => setWritten((keys) => [...keys, key!])} />
            ) : (
              <a
                href={`/therapist/patients/${session.patientId}`}
                target="_blank"
                rel="noopener"
                className={`${buttonStyles.button} ${buttonStyles.primary} ${styles.open}`}
                data-short="תקציר"
                onClick={() => putBriefRequest(session.patientId, session.briefToday ? "show" : "create")}
              >
                {session.briefToday ? "הצגת התקציר" : "הכנת תקציר"}
              </a>
            )}
            {phase.name === "early" && (
              <Button variant="secondary" className={styles.boxed} data-short="תזכיר לי" onClick={() => choose("snoozed")}>
                תזכיר לי {SECOND_REMINDER_MINUTES} דקות לפני
              </Button>
            )}
            <Button variant="quiet" className={styles.close} aria-label="סגירה" title="סגירה" onClick={() => choose("closed")}>
              <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true" focusable="false">
                <path d="M18 6 6 18M6 6l12 12" />
              </svg>
            </Button>
          </div>
        </aside>
      )}
    </div>
  );
}
