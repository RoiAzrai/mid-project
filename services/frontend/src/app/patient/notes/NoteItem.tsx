import { useId } from "react";

import { Button } from "../../../components/Button";
import { DownloadSummaryButton } from "../../../components/summary/DownloadSummaryButton";
import { AI_RECORDING_LINE } from "../../../lib/ai-text";
import type { Summary } from "../../../lib/notes";
import styles from "./notes.module.css";
import { downloadPatientSummaryAction } from "./summary-actions";

type Props = { summary: Summary; open: boolean; onToggle: () => void };

/** The note is rendered as plain text only: React escapes it, so markup in a note shows as typed. */
export function NoteItem({ summary, open, onToggle }: Props) {
  const bodyId = useId();
  return (
    <li className={styles.item}>
      <div className={styles.row}>
        <h2 className={styles.title}>{summary.title}</h2>
        <div className={styles.tools}>
          <Button
            variant="secondary"
            onClick={onToggle}
            aria-expanded={open}
            aria-controls={bodyId}
            className={styles.toggle}
            aria-label={`תוכן הסיכום: ${summary.title}`}
            title="תוכן הסיכום"
          >
            <svg className={styles.chevron} width="20" height="20" viewBox="0 0 20 20" fill="none" aria-hidden="true" focusable="false">
              <path d="M5 8l5 5 5-5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </Button>
          <DownloadSummaryButton
            iconOnly
            ariaLabel={`הורדת הסיכום: ${summary.title}`}
            load={() => downloadPatientSummaryAction(summary.noteId)}
          />
        </div>
      </div>
      <div id={bodyId} className={styles.body} hidden={!open}>
        <p dir="auto" className={styles.text}>
          {summary.text}
        </p>
        {summary.homework && (
          <div className={styles.homework}>
            <h3 className={styles.homeworkTitle}>משימות לבית</h3>
            <p dir="auto" className={styles.text}>
              {summary.homework}
            </p>
          </div>
        )}
        {summary.ai && <p className="ai-line">{AI_RECORDING_LINE}</p>}
      </div>
    </li>
  );
}
