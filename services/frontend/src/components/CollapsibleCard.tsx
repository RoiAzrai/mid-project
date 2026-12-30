"use client";

import { useState, type ReactNode } from "react";

import styles from "./CollapsibleCard.module.css";

/** The badge shows at most this many. */
const BADGE_MAX = 99;

type Props = {
  /** The start of the ids: `<id>-title` and `<id>-list`. */
  id: string;
  title: string;
  count: number;
  /** What the number counts, for a screen reader. */
  countLabel: string;
  listLabel: string;
  listClassName?: string;
  /** For a list with nothing in it to reach by keyboard, so it can still be scrolled. */
  listTabIndex?: number;
  /** Shown instead of the list, with no badge, when the count is 0. */
  empty?: ReactNode;
  /** The `<li>` rows. */
  children: ReactNode;
};

/**
 * A titled card, closed until opened, with a count in a small badge and a chevron. Its list scrolls inside it.
 * Whether it is open is only this component's state.
 */
export function CollapsibleCard({ id, title, count, countLabel, listLabel, listClassName, listTabIndex, empty, children }: Props) {
  const [open, setOpen] = useState(false);
  return (
    <section className={styles.card} aria-labelledby={`${id}-title`}>
      <h2 id={`${id}-title`} className={styles.heading}>
        <button type="button" className={styles.toggle} aria-expanded={open} aria-controls={`${id}-list`} onClick={() => setOpen((was) => !was)}>
          <span>{title}</span>
          {count > 0 && (
            <>
              <span className={styles.badge} aria-hidden="true">
                {count > BADGE_MAX ? `${BADGE_MAX}+` : String(count)}
              </span>
              <span className="visually-hidden">{`(${countLabel})`}</span>
            </>
          )}
          <svg className={styles.chevron} width="20" height="20" viewBox="0 0 20 20" fill="none" aria-hidden="true" focusable="false">
            <path d="M5 8l5 5 5-5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </button>
      </h2>
      {count > 0 ? (
        <ul id={`${id}-list`} className={listClassName ? `${styles.list} ${listClassName}` : styles.list} hidden={!open} tabIndex={listTabIndex} aria-label={listLabel}>
          {children}
        </ul>
      ) : (
        <div id={`${id}-list`} hidden={!open}>
          {empty}
        </div>
      )}
    </section>
  );
}
