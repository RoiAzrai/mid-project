import Link from "next/link";
import { useId } from "react";

import buttonStyles from "../../../components/Button.module.css";
import { Button } from "../../../components/Button";
import type { Summary } from "../../../lib/notes";
import styles from "./notes.module.css";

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
            aria-label={`תוכן הסיכום: ${summary.title}`}
          >
            תוכן הסיכום<span aria-hidden="true">{open ? "▴" : "▾"}</span>
          </Button>
          <Link
            href={`/patient/notes/${summary.noteId}`}
            className={`${buttonStyles.button} ${buttonStyles.quiet}`}
            aria-label={`שמירה כ-PDF: ${summary.title}`}
          >
            שמירה כ-PDF
          </Link>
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
      </div>
    </li>
  );
}
