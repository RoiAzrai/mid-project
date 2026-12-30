"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { Fragment, startTransition, useEffect, useRef, useState } from "react";

import { Alert } from "../../../../components/Alert";
import { Button } from "../../../../components/Button";
import { ConfirmDialog } from "../../../../components/ConfirmDialog";
import { EmptyState } from "../../../../components/EmptyState";
import { holdBrief, useBriefPending } from "../../../../lib/brief-pending";
import { BRIEF_DELETE_TEXT, BRIEF_MESSAGES, SUGGESTION_LABEL, type BriefView } from "../../../../lib/brief";
import { takeBriefRequest } from "../../../../lib/reminder";
import { withLocalDates } from "../../../../lib/time";
import { createBriefAction, deleteBriefAction } from "./brief-actions";
import styles from "./patient.module.css";

type Props = { patientId: string; saved: BriefView | null; loadFailed: boolean; noteIds: string[] };

/**
 * The brief of one patient. It is closed until asked for: a new one is written, or the last one is
 * shown by its date. A shown brief can be written again, closed or deleted. It is never saved as a summary: a
 * summary belongs to one meeting and is written by the therapist.
 */
export function BriefSection({ patientId, saved, loadFailed, noteIds }: Props) {
  const router = useRouter();
  /** Also when Togepy writes it: another request would be a second model call. */
  const pending = useBriefPending(patientId);
  const savedAt = saved?.generatedAt ?? null;
  const [seen, setSeen] = useState(savedAt);
  /** The brief that is saved, as far as this screen knows. */
  const [current, setCurrent] = useState(saved);
  const [open, setOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [deleted, setDeleted] = useState(false);
  const [error, setError] = useState<{ message: string; creation: boolean } | null>(null);
  // Set at once, unlike the state: a second click before the next render does nothing.
  const running = useRef(false);

  // The server has another one now, or none: a deleted or edited note that it cites removes it.
  if (savedAt !== seen) {
    setSeen(savedAt);
    setCurrent(saved);
    if (!saved) setOpen(false);
  }
  const brief = open && !creating ? current : null;

  function run(work: () => Promise<void>, busy: (value: boolean) => void) {
    if (running.current) return;
    running.current = true;
    setError(null);
    setDeleted(false);
    busy(true);
    // Not inside a transition: a long wait would hold back the recordings' status refresh.
    void work()
      // A redirect to /login (401) has to reach Next's boundary.
      .catch((failure) => startTransition(() => {
        throw failure;
      }))
      .finally(() => {
        running.current = false;
        busy(false);
      });
  }

  function create() {
    run(async () => {
      // Closed first: if this fails, the older brief must not stay on the screen as if it were new.
      setOpen(false);
      const result = await createBriefAction(patientId).finally(holdBrief(patientId));
      if (!result.ok) return setError({ message: result.message, creation: true });
      setCurrent(result.brief);
      setOpen(true);
      router.refresh(); // a source may be a note the page does not have yet
    }, setCreating);
  }

  function remove() {
    setConfirming(false);
    run(async () => {
      const result = await deleteBriefAction(patientId);
      if (!result.ok) return setError({ message: result.message, creation: false });
      setCurrent(null);
      setOpen(false);
      setDeleted(true);
      router.refresh();
    }, setDeleting);
  }

  function show() {
    setError(null);
    setOpen(true);
  }

  function close() {
    setError(null);
    setOpen(false);
  }

  // Asked for by the next-session card of the home page. Taken once: a reload does nothing.
  useEffect(() => {
    const request = takeBriefRequest(patientId);
    if (request === "create") create();
    if (request === "show") show();
  }, []);

  return (
    <>
      <div className={styles.actions}>
        {/* One primary action: showing the saved brief when there is one, otherwise writing one. */}
        {!brief && !creating && current && (
          <Button onClick={show}>
            {/* One element: the button spaces its children apart. */}
            <span>
              הצג תקציר אחרון ({current.day}, <bdi dir="ltr">{current.time}</bdi>)
            </span>
          </Button>
        )}
        <Button variant={current && !creating ? "secondary" : "primary"} onClick={create} disabled={deleting || pending} busy={creating}>
          {brief ? "צור מחדש" : "צור תקציר"}
        </Button>
        {brief && (
          <>
            <Button variant="secondary" onClick={close} disabled={deleting}>
              סגור
            </Button>
            <Button variant="danger" onClick={() => setConfirming(true)} busy={deleting}>
              מחק
            </Button>
          </>
        )}
        {creating && <p role="status">{BRIEF_MESSAGES.creating}</p>}
      </div>
      {error && <Alert tone="danger">{error.message}</Alert>}
      {error?.creation && !brief && current && <p className={styles.note}>{BRIEF_MESSAGES.noNew}</p>}
      {deleted && (
        <p role="status" className={styles.note}>
          {BRIEF_MESSAGES.deleted}
        </p>
      )}
      {!current && loadFailed && <Alert tone="danger">{BRIEF_MESSAGES.loadFailed}</Alert>}
      {!current && !loadFailed && !creating && !deleted && <EmptyState>{BRIEF_MESSAGES.none}</EmptyState>}
      {brief && (
        <div className={styles.briefBody}>
          <BriefText brief={brief} noteIds={noteIds} />
        </div>
      )}
      {confirming && (
        <ConfirmDialog
          title={BRIEF_DELETE_TEXT.title}
          confirmLabel={BRIEF_DELETE_TEXT.confirm}
          onConfirm={remove}
          onBack={() => setConfirming(false)}
        >
          <p>{BRIEF_DELETE_TEXT.body}</p>
        </ConfirmDialog>
      )}
    </>
  );
}

type BriefTextProps = {
  brief: BriefView;
  /** The notes with a row on this page, which a source can link to. */
  noteIds: string[];
  /** Set on another screen: every source links to its note on this patient page. */
  notesPage?: string;
};

/** A brief with its sources and the labelled suggestions. The assistant shows it too. */
export function BriefText({ brief, noteIds, notesPage }: BriefTextProps) {
  // Each note once, numbered in the order it is first cited.
  const sources = [...new Map(brief.sentences.flatMap((s) => s.sources).map((s) => [s.noteId, s])).values()];
  const numbers = new Map(sources.map((source, at) => [source.noteId, at + 1]));
  const href = (noteId: string) =>
    notesPage || noteIds.includes(noteId) ? `${notesPage ?? ""}#note-${noteId}` : undefined;
  // Here a source is a jump within the page (the meeting list opens its row on "hashchange"); from another
  // screen it is a navigation that keeps that screen's memory.
  const Source = notesPage ? Link : "a";
  const sourceProps = notesPage ? { prefetch: false } : {};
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
                {withLocalDates(sentence.text)}
                {sentence.sources.map((source) => {
                  const number = numbers.get(source.noteId);
                  const name = `מקור ${number}: רשומה מ-${source.day}`;
                  const link = href(source.noteId);
                  return link ? (
                    <Source key={source.noteId} href={link} {...sourceProps} className={styles.marker} aria-label={name}>
                      {number}
                    </Source>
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
                    <Source href={link} {...sourceProps} className={styles.chip}>
                      {label}
                    </Source>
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
                  {withLocalDates(suggestion.text)}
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
