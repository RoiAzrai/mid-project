// What one page load tells the next one about the chat: only that it was emptied because another therapist logged in.
// A mark with no text in it, in sessionStorage, read once; the login page clears it. Browser only.

const SWITCHED = "tb_assistant_switched";

export function putSwitched(): void {
  try {
    sessionStorage.setItem(SWITCHED, "1");
  } catch {
    // The chat is still emptied, without the sentence that says why.
  }
}

/** Whether the chat has to say it was emptied. Reads and clears in one step. */
export function takeSwitched(): boolean {
  try {
    const marked = sessionStorage.getItem(SWITCHED) !== null;
    sessionStorage.removeItem(SWITCHED);
    return marked;
  } catch {
    return false;
  }
}

/** The login page: nothing of the last session goes on to the next one. */
export const clearSwitched = (): void => void takeSwitched();
