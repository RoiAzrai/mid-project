"use client";

import { useState } from "react";

import { saveTextFile, summaryFile, type Summary } from "../../../lib/notes";
import { NoteItem } from "./NoteItem";
import styles from "./notes.module.css";

export function NoteList({ summaries }: { summaries: Summary[] }) {
  // Keyed by the file name: unique per note, and it holds only a date.
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());

  function toggle(key: string) {
    setOpen((before) => {
      const next = new Set(before);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  }

  return (
    <ul className={styles.list}>
      {summaries.map((summary) => (
        <NoteItem
          key={summary.fileName}
          summary={summary}
          open={open.has(summary.fileName)}
          onToggle={() => toggle(summary.fileName)}
          onDownload={() => saveTextFile(summary.fileName, summaryFile(summary))}
        />
      ))}
    </ul>
  );
}
