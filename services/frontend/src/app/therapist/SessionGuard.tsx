"use client";

// A tab stays open while someone else logs in on the same browser, and its screens were rendered for the
// therapist before. Back on the tab, the server is asked whose session this is, as the chat asks.
import { useEffect, useState, type ReactNode } from "react";

import Loading from "../loading";
import { askSession, leave } from "./assistant/ConversationProvider";

/** Around the whole shell: names are on every screen. `checkTimeoutMs`: how long a check may take, and how long
 * until one with no clear answer is made again. */
export function SessionGuard({ owner, checkTimeoutMs, children }: { owner: string; checkTimeoutMs: number; children: ReactNode }) {
  const [gone, setGone] = useState(false);

  useEffect(() => {
    let latest = 0;
    let left = false;
    let retry: ReturnType<typeof setTimeout> | undefined;

    async function check() {
      clearTimeout(retry);
      if (document.visibilityState !== "visible") return; // asked when it is shown again
      const asked = ++latest;
      const answer = await askSession(owner, checkTimeoutMs);
      // Asked again meanwhile, or unmounted: this one may be from before the login changed.
      if (asked !== latest) return;
      if (answer === "unknown") {
        retry = setTimeout(() => void check(), checkTimeoutMs);
        return;
      }
      // Once left, the old screen never comes back, also for its own therapist: it is loaded again.
      if (answer === "mine" && !left) return;
      left = true;
      // Removed, not covered: what was typed here goes too.
      setGone(true);
      leave(answer === "none" ? "login" : "home");
    }

    const back = () => void check();
    document.addEventListener("visibilitychange", back);
    window.addEventListener("focus", back);
    return () => {
      latest += 1;
      clearTimeout(retry);
      document.removeEventListener("visibilitychange", back);
      window.removeEventListener("focus", back);
    };
  }, [owner, checkTimeoutMs]);

  return gone ? <Loading /> : children;
}
