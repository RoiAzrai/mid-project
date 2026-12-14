// The pages the user opened inside the app in this tab, for the back button (R4). It lives in memory only: a full page
// load (a direct link, a new tab, a reload) starts empty, and then the button goes to the home screen. Paths only:
// no query, no id of a note, nothing that is stored.

/** The in-app pages of this page load, oldest first. The last one is the open page. */
let stack: string[] = [];
let replacing = false;

/** The next path change replaces the open page instead of adding one (router.replace). */
export function markReplace(): void {
  replacing = true;
}

/**
 * The open page is `path`. `viaHistory` is true when the browser's own back or forward button moved there:
 * a move to the page before the last one is then a step back, and any other move adds a page.
 */
export function recordPath(path: string, viaHistory: boolean): void {
  const last = stack[stack.length - 1];
  if (last === path) {
    replacing = false;
    return;
  }
  if (replacing) {
    stack = [...stack.slice(0, -1), path];
    replacing = false;
  } else if (viaHistory && stack.length >= 2 && stack[stack.length - 2] === path) {
    stack = stack.slice(0, -1);
  } else {
    stack = [...stack, path];
  }
  // A replace can leave the same page twice in a row: it is one page.
  stack = stack.filter((item, at) => item !== stack[at - 1]);
}

/** True when the app itself opened an earlier page in this tab. */
export const hasPreviousPage = (): boolean => stack.length > 1;

/** For tests: a fresh page load. */
export function resetBackStack(): void {
  stack = [];
  replacing = false;
}
