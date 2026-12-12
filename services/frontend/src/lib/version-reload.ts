// An open tab reloads itself once after a deploy, and only when nothing would be lost. Both versions
// come from the same image (NEXT_PUBLIC_BUILD_SHA, baked in at build time), so after the reload they are
// equal; sessionStorage allows at most one reload per server version, so it can never loop.

/** The route that tells the build of the server. Outside the proxy's matcher: no login needed. */
export const VERSION_PATH = "/version";
/** sessionStorage key: the server version this tab already reloaded for. */
export const RELOAD_KEY = "reloadedFor";
/** How often an open tab asks, on top of mount and the tab becoming visible. */
export const CHECK_MS = 60_000;

type Versions = { mine: string | undefined; server: string | undefined; reloadedFor: string | null; safe: boolean };

/** Reload only for a real build (not dev), a different server build, not reloaded for yet, and safe now. */
export function shouldReload({ mine, server, reloadedFor, safe }: Versions): boolean {
  if (!mine || mine === "dev") return false;
  if (!server || server === mine) return false;
  if (reloadedFor === server) return false;
  return safe;
}

// Work that a reload would break and that the page cannot see in its fields: dictation and an upload.
let holds = 0;

/** Holds reloads off until the returned function is called (once; more calls do nothing). */
export function holdReload(): () => void {
  holds += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    holds -= 1;
  };
}

export const reloadHeld = (): boolean => holds > 0;

/** The parts of an input or a textarea that are read. */
export type FieldLike = { tagName: string; type: string; value: string; files?: { length: number } | null };
type Root = { querySelectorAll(selectors: string): ArrayLike<FieldLike> };

/** Input types the user types into. Dates, choices and buttons are not text a reload would lose. */
const TEXT_TYPES = new Set(["text", "search", "email", "password", "tel", "url", "number"]);

/** True when a field holds something the user put there: typed text or a chosen file. */
export function holdsUserInput(field: FieldLike): boolean {
  if (field.tagName.toLowerCase() === "textarea") return field.value !== "";
  if (field.type === "file") return (field.files?.length ?? 0) > 0;
  return TEXT_TYPES.has(field.type) && field.value !== "";
}

/** Safe: no dictation or upload running, and no field on the page holds text or a file. */
export function pageIsSafe(root: Root): boolean {
  if (reloadHeld()) return false;
  return !Array.from(root.querySelectorAll("input, textarea")).some(holdsUserInput);
}
