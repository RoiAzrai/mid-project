"use client";

import Link from "next/link";

import buttonStyles from "../../components/Button.module.css";
import { putBriefRequest } from "../../lib/reminder";
import styles from "./home.module.css";
import type { NextSessionCardData } from "./next-session-data";

/** Who is next and when, and the one thing to do now: open their brief, or have it written. */
export function NextSessionCard({ patientId, name, day, time, hasBrief }: NextSessionCardData) {
  return (
    <section className={styles.next} aria-labelledby="next-session-name">
      <div>
        <p className={styles.eyebrow}>
          הפגישה הבאה: {day}, <bdi dir="ltr">{time}</bdi>
        </p>
        <h2 id="next-session-name" className={styles.nextName}>
          <bdi>{name}</bdi>
        </h2>
      </div>
      {/* Inside the app: a full load would drop the conversation with Togepy, which lives in memory. */}
      <Link
        prefetch={false}
        href={`/therapist/patients/${patientId}`}
        className={`${buttonStyles.button} ${buttonStyles.primary} ${styles.nextAction}`}
        onClick={() => putBriefRequest(patientId, hasBrief ? "show" : "create")}
      >
        {hasBrief ? "הצגת התקציר" : "הכנת תקציר"}
      </Link>
    </section>
  );
}
