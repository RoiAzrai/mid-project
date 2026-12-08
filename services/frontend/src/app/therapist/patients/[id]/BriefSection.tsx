"use client";

import { useRouter } from "next/navigation";
import { startTransition, useRef, useState } from "react";

import { Alert } from "../../../../components/Alert";
import { Button } from "../../../../components/Button";
import { EmptyState } from "../../../../components/EmptyState";
import { BRIEF_MESSAGES, SUGGESTION_LABEL, type BriefView } from "../../../../lib/brief";
import { createBriefAction } from "./brief-actions";
import styles from "./patient.module.css";

type Props = { patientId: string; saved: BriefView | null; loadFailed: boolean; noteIds: string[] };

/** The saved brief and the button that writes a new one. */
export function BriefSection({ patientId, saved, loadFailed, noteIds }: Props) {
  const router = useRouter();
  const [created, setCreated] = useState<BriefView | null>(null);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Set at once, unlike the state: a second click before the next render does nothing.
  const running = useRef(false);
  const brief = created ?? saved;

  function create() {
    if (running.current) return;
    running.current = true;
    setError(null);
    setCreating(true);
    // Not inside a transition: a long wait would hold back the recordings' status refresh.
    void createBriefAction(patientId)
      .then((result) => {
        if (!result.ok) return setError(result.message);
        setCreated(result.brief);
        router.refresh(); // a source may be a note the page does not have yet
      })
      // A redirect to /login (401) has to reach Next's boundary.
      .catch((failure) => startTransition(() => {
        throw failure;
      }))
      .finally(() => {
        running.current = false;
        setCreating(false);
      });
  }

  return (
    <>
      <div className={styles.actions}>
        <Button onClick={create} disabled={creating} aria-busy={creating}>
          צור תקציר
        </Button>
        {creating && <p role="status">{BRIEF_MESSAGES.creating}</p>}
      </div>
      {error && <Alert tone="danger">{error}</Alert>}
      {!brief && loadFailed && <Alert tone="danger">{BRIEF_MESSAGES.loadFailed}</Alert>}
      {!brief && !loadFailed && <EmptyState>{BRIEF_MESSAGES.none}</EmptyState>}
      {brief && <BriefText brief={brief} noteIds={noteIds} />}
    </>
  );
}

type BriefTextProps = {
  brief: BriefView;
  /** The notes with a row on this page, which a source can link to. */
  noteIds: string[];
  /** Set on another screen: every source links to its note on this patient page, in a new tab. */
  notesPage?: string;
};

/** A brief with its sources and the labelled suggestions. The assistant shows it too. */
export function BriefText({ brief, noteIds, notesPage }: BriefTextProps) {
  return (
    <>
      <p className={styles.note}>
        נוצר ב-{brief.day}, <bdi dir="ltr">{brief.time}</bdi>
      </p>
      {!brief.enough && <EmptyState>{BRIEF_MESSAGES.notEnough}</EmptyState>}
      {brief.sentences.length > 0 && (
        <ul className={styles.list}>
          {brief.sentences.map((sentence, at) => (
            <li key={at} className={styles.item}>
              <p dir="auto" className={styles.text}>
                {sentence.text}
              </p>
              <div className={styles.sources}>
                {sentence.sources.map((source) =>
                  notesPage || noteIds.includes(source.noteId) ? (
                    <a
                      key={source.noteId}
                      href={`${notesPage ?? ""}#note-${source.noteId}`}
                      target={notesPage && "_blank"}
                      rel={notesPage && "noopener"}
                      className={styles.chip}
                    >
                      רשומה מ-{source.day}
                    </a>
                  ) : (
                    <span key={source.noteId} className={styles.chip}>
                      רשומה מ-{source.day}
                    </span>
                  ),
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
      {brief.suggestions.length > 0 && (
        <aside className={styles.suggestions} aria-label={SUGGESTION_LABEL}>
          <h3 className={styles.label}>{SUGGESTION_LABEL}</h3>
          <ul className={styles.list}>
            {brief.suggestions.map((suggestion, at) => (
              <li key={at} className={styles.item}>
                <p dir="auto" className={styles.text}>
                  {suggestion.text}
                </p>
                <div className={styles.sources}>
                  {suggestion.sources.map((source, index) => (
                    <span key={index} className={styles.chip}>
                      {source}
                    </span>
                  ))}
                </div>
              </li>
            ))}
          </ul>
        </aside>
      )}
    </>
  );
}
