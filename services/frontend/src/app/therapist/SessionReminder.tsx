"use client";

import { useEffect, useState } from "react";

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
import { nextSessionAction } from "./reminder-actions";
import styles from "./reminder.module.css";

/**
 * A small card in the corner before the next appointment, on every therapist screen. It blocks
 * nothing and takes no focus. It checks on every new minute; a failed check shows nothing.
 */
export function SessionReminder() {
  const [session, setSession] = useState<NextSession | null>(null);
  const [now, setNow] = useState(0);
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
        .catch(() => setSession(null))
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
          <p className={styles.when}>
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
            <a
              href={`/therapist/patients/${session.patientId}`}
              target="_blank"
              rel="noopener"
              className={`${buttonStyles.button} ${buttonStyles.primary} ${styles.open}`}
              onClick={() => putBriefRequest(session.patientId, session.briefToday ? "show" : "create")}
            >
              {session.briefToday ? "הצגת התקציר" : "הכנת תקציר"}
            </a>
            {phase.name === "early" && (
              <Button variant="secondary" onClick={() => choose("snoozed")}>
                תזכיר לי {SECOND_REMINDER_MINUTES} דקות לפני
              </Button>
            )}
            <Button variant="quiet" onClick={() => choose("closed")}>
              סגירה
            </Button>
          </div>
        </aside>
      )}
    </div>
  );
}
