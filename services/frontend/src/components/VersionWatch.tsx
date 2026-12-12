"use client";

import { useEffect } from "react";

import { CHECK_MS, pageIsSafe, RELOAD_KEY, shouldReload, VERSION_PATH } from "../lib/version-reload";

/** The build of this page, baked in at build time. "dev" or unset: local runs and tests, never checked. */
const MINE = process.env.NEXT_PUBLIC_BUILD_SHA;

/** Mounted once in the root layout. Asks the server's build on mount, when the tab shows, and every minute. */
export function VersionWatch() {
  useEffect(() => {
    if (!MINE || MINE === "dev") return;
    let stopped = false;

    async function check() {
      let server: unknown;
      try {
        const response = await fetch(VERSION_PATH, { cache: "no-store" });
        if (!response.ok) return;
        server = ((await response.json()) as { v?: unknown }).v;
      } catch {
        return; // offline or mid-deploy: the next check asks again
      }
      if (stopped || typeof server !== "string") return;
      try {
        if (!shouldReload({ mine: MINE, server, reloadedFor: sessionStorage.getItem(RELOAD_KEY), safe: pageIsSafe(document) })) return;
        sessionStorage.setItem(RELOAD_KEY, server);
      } catch {
        return; // no sessionStorage: no guard against a second reload, so none at all
      }
      location.reload();
    }

    const onVisible = () => {
      if (document.visibilityState === "visible") void check();
    };
    void check();
    document.addEventListener("visibilitychange", onVisible);
    const timer = setInterval(() => void check(), CHECK_MS);
    return () => {
      stopped = true;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);
  return null;
}
