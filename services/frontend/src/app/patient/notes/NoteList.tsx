"use client";

import { useState } from "react";

import type { Summary } from "../../../lib/notes";
import { NoteItem } from "./NoteItem";
import styles from "./notes.module.css";

export function NoteList({ summaries }: { summaries: Summary[] }) {
  // Keyed by the note id: unique per note.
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
          key={summary.noteId}
          summary={summary}
          open={open.has(summary.noteId)}
          onToggle={() => toggle(summary.noteId)}
        />
      ))}
    </ul>
  );
}
