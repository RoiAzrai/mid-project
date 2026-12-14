"use client";

import { useRef, useState } from "react";

import { summaryRequestMessage, WRITE_SUMMARY_LABEL, WRITING_SUMMARY_LABEL } from "../lib/assistant";
import { Button } from "./Button";
import styles from "./MissingSummaries.module.css";

/**
 * Past meetings without a summary, one "write a summary" button each. The list comes from code (a tool result or the
 * records), never from the model's text. A button only sends the fixed chat message, as a typed one would: the proposal
 * card and its Confirm button still decide everything. No id is sent.
 * `onAsk` returns true when the message was sent, then calls `settled` with whether the reply came. While it waits the
 * button shows a spinner; after a reply it stays used up (disabled), after a failure it can be pressed again.
 */
export function MissingSummaries({
  items,
  onAsk,
  busy = false,
  label,
}: {
  items: { name: string; when: string }[];
  onAsk: (question: string, settled: (ok: boolean) => void) => boolean;
  busy?: boolean;
  label?: string;
}) {
  const [asked, setAsked] = useState<number[]>([]);
  const [pending, setPending] = useState<number | null>(null);
  // Set at once, unlike the state: a click on an old render's handler still finds the button used.
  const used = useRef(new Set<number>());
  return (
    <ul className={styles.list} aria-label={label}>
      {items.map((item, at) => {
        const waiting = pending === at;
        return (
          <li key={at} className={styles.item}>
            <span className={styles.text}>
              <bdi>{item.name}</bdi>, <bdi>{item.when}</bdi>
            </span>
            <Button
              variant="secondary"
              className={styles.button}
              busy={waiting}
              disabled={busy || asked.includes(at)}
              aria-label={`${waiting ? "יוצר סיכום" : WRITE_SUMMARY_LABEL} ל${item.name}, ${item.when}`}
              onClick={() => {
                if (used.current.has(at)) return;
                const sent = onAsk(summaryRequestMessage(item.name), (ok) => {
                  setPending(null);
                  if (ok) setAsked((previous) => [...previous, at]);
                  else used.current.delete(at);
                });
                if (!sent) return;
                used.current.add(at);
                setPending(at);
              }}
            >
              {waiting ? WRITING_SUMMARY_LABEL : WRITE_SUMMARY_LABEL}
            </Button>
          </li>
        );
      })}
    </ul>
  );
}
