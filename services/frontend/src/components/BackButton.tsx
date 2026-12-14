"use client";

import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef } from "react";

import { hasPreviousPage, recordPath } from "../lib/back-stack";
import styles from "./BackButton.module.css";

/**
 * The back button at the top of every inner page: an arrow, no text. It goes to the previous page the user opened
 * inside the app; with none (a direct link, a new tab) it goes to the home screen. It is a plain button that only
 * navigates: it is in no form and calls no server action. Not drawn on the home screen.
 * In RTL the arrow points right, the way back reads.
 */
export function BackButton({ home }: { home: string }) {
  const path = usePathname() ?? home;
  const router = useRouter();
  const fromHistory = useRef(false);
  // The page the back button left, to skip a duplicate entry of the same page that a replace can leave in the history.
  const leaving = useRef<string | null>(null);
  const open = useRef(path);
  open.current = path;

  useEffect(() => {
    const onPop = () => {
      // Landing on the same page again changes no path, so nothing would clear the flag.
      fromHistory.current = location.pathname !== open.current;
      if (leaving.current !== null && leaving.current === location.pathname) {
        leaving.current = null;
        history.back();
      } else leaving.current = null;
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  useEffect(() => {
    recordPath(path, fromHistory.current);
    fromHistory.current = false;
  }, [path]);

  if (path === home) return null;

  function back() {
    if (hasPreviousPage()) {
      leaving.current = path;
      router.back();
    } else router.push(home);
  }

  return (
    <button type="button" className={styles.back} onClick={back} aria-label="חזרה" title="חזרה">
      {/* Right-pointing arrow: "back" in a right-to-left page. */}
      <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
        <path d="M5 12h14M13 6l6 6-6 6" />
      </svg>
    </button>
  );
}
