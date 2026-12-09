// One approved summary as a printable page. The browser's print dialog saves it as a PDF.
// Only the therapist who owns the patient can open it: records-service answers 403 for anyone else.
import type { Metadata } from "next";
import Link from "next/link";
import { cache } from "react";

import { Alert } from "../../../../../../components/Alert";
import { ApiError } from "../../../../../../lib/api/client";
import { getNote, getPatient } from "../../../../../../lib/api/records";
import { getConfig } from "../../../../../../lib/config";
import { summaryPrint } from "../../../../../../lib/summary-print";
import { isNoteId, THERAPIST_MESSAGES } from "../../../../../../lib/therapist-text";
import { loadPatient } from "../../load-patient";
import { PrintSummary } from "./PrintSummary";
import styles from "./summary.module.css";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ id: string; noteId: string }> };

/** One read per request: the title and the page both use it. */
const loadSummary = cache((id: string, noteId: string) => {
  const { APP_TIME_ZONE: timeZone } = getConfig();
  return loadPatient(id, async (token, therapistName) => {
    if (!isNoteId(noteId)) return { error: THERAPIST_MESSAGES.noteMissing };
    const [patient, note] = await Promise.all([
      getPatient(token, id),
      getNote(token, id, noteId).catch((error) => {
        if (error instanceof ApiError && error.kind === "not-found") return null;
        throw error;
      }),
    ]);
    // Only an approved written note or recording is a summary. A draft, a PDF or another patient's note is not found.
    if (!note || note.patient_id !== id || note.type === "pdf" || note.status !== "approved") {
      return { error: THERAPIST_MESSAGES.noteMissing };
    }
    return summaryPrint(note, { patientName: patient.display_name, therapistName, timeZone });
  });
});

/** The browser suggests this as the PDF's file name. It holds the day only, never the patient's name. */
export async function generateMetadata({ params }: Params): Promise<Metadata> {
  const { id, noteId } = await params;
  const loaded = await loadSummary(id, noteId);
  return "error" in loaded ? {} : { title: loaded.title };
}

export default async function Page({ params }: Params) {
  const { id, noteId } = await params;
  const loaded = await loadSummary(id, noteId);

  if ("error" in loaded) return <Alert tone="danger">{loaded.error}</Alert>;

  return (
    <>
      <div className={styles.toolbar}>
        <Link href={`/therapist/patients/${id}`}>חזרה לדף המטופל/ת</Link>
        <PrintSummary />
      </div>
      <article className={styles.doc} aria-labelledby="summary-title">
        <header className={styles.band}>
          <div className={styles.brand}>
            <span className={styles.brandLeft}>
              <svg width="40" height="40" viewBox="0 0 48 48" aria-hidden="true">
                <rect width="48" height="48" rx="12" fill="#FFFFFF" />
                <path d="M24 37V23" stroke="#24506B" strokeWidth="2.5" strokeLinecap="round" fill="none" />
                <path d="M24 26c-6.5 0-9-4-9-9 6.5 0 9 4 9 9z" fill="#24506B" />
                <path d="M24 23c0-5.5 3-9 9-9 0 5.5-3 9-9 9z" fill="#D49A3A" />
              </svg>
              <span className={styles.brandName}>TheraBrief</span>
            </span>
            <span className={styles.chip}>מאושר</span>
          </div>
          <h1 id="summary-title" className={styles.title}>
            סיכום פגישה
          </h1>
        </header>

        <dl className={styles.details}>
          <div>
            <dt>מטופל/ת</dt>
            <dd>{loaded.patientName}</dd>
          </div>
          <div>
            <dt>מטפל/ת</dt>
            <dd>{loaded.therapistName}</dd>
          </div>
          <div>
            <dt>{loaded.dateLabel}</dt>
            <dd>{loaded.date}</dd>
          </div>
          {loaded.time && (
            <div>
              <dt>שעת הפגישה</dt>
              <dd>
                <bdi dir="ltr">{loaded.time}</bdi>
              </dd>
            </div>
          )}
        </dl>

        {loaded.paragraphs.length > 0 && (
          <section className={styles.section} aria-labelledby="summary-text">
            <h2 id="summary-text">סיכום</h2>
            {loaded.paragraphs.map((line, at) => (
              <p key={at} dir="auto">
                {line}
              </p>
            ))}
          </section>
        )}

        {loaded.tasks.length > 0 && (
          <section className={styles.section} aria-labelledby="summary-tasks">
            <h2 id="summary-tasks">משימות להמשך</h2>
            <ul>
              {loaded.tasks.map((task, at) => (
                <li key={at} dir="auto">
                  {task}
                </li>
              ))}
            </ul>
          </section>
        )}

        <p className={styles.signature}>
          המטפל/ת: <span>{loaded.therapistName}</span>
        </p>
        <footer className={styles.footer}>נתוני דמה בלבד</footer>
      </article>
    </>
  );
}
