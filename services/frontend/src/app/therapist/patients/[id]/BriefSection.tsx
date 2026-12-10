"use client";

import { useRouter } from "next/navigation";
import { Fragment, startTransition, useRef, useState } from "react";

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
  // Each note once, numbered in the order it is first cited.
  const sources = [...new Map(brief.sentences.flatMap((s) => s.sources).map((s) => [s.noteId, s])).values()];
  const numbers = new Map(sources.map((source, at) => [source.noteId, at + 1]));
  const href = (noteId: string) =>
    notesPage || noteIds.includes(noteId) ? `${notesPage ?? ""}#note-${noteId}` : undefined;
  const newTab = { target: notesPage && "_blank", rel: notesPage && "noopener" };
  return (
    <>
      <p className={styles.note}>
        נוצר ב-{brief.day}, <bdi dir="ltr">{brief.time}</bdi>
      </p>
      {!brief.enough && <EmptyState>{BRIEF_MESSAGES.notEnough}</EmptyState>}
      {brief.sentences.length > 0 && (
        <>
          <p dir="auto" className={`${styles.text} ${styles.paragraph}`}>
            {brief.sentences.map((sentence, at) => (
              <Fragment key={at}>
                {at > 0 && " "}
                {sentence.text}
                {sentence.sources.map((source) => {
                  const number = numbers.get(source.noteId);
                  const name = `מקור ${number}: רשומה מ-${source.day}`;
                  const link = href(source.noteId);
                  return link ? (
                    <a key={source.noteId} href={link} {...newTab} className={styles.marker} aria-label={name}>
                      {number}
                    </a>
                  ) : (
                    <span key={source.noteId} className={styles.marker}>
                      <span aria-hidden="true">{number}</span>
                      <span className="visually-hidden">{name}</span>
                    </span>
                  );
                })}
              </Fragment>
            ))}
          </p>
          <p className={styles.sourcesTitle}>מקורות:</p>
          <ol className={styles.sourceList} aria-label="מקורות">
            {sources.map((source, at) => {
              const label = `${at + 1}. רשומה מ-${source.day}`;
              const link = href(source.noteId);
              return (
                <li key={source.noteId}>
                  {link ? (
                    <a href={link} {...newTab} className={styles.chip}>
                      {label}
                    </a>
                  ) : (
                    <span className={styles.chip}>{label}</span>
                  )}
                </li>
              );
            })}
          </ol>
        </>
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
