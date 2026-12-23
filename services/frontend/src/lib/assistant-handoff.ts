// A first message handed from the home page to the assistant screen. In the tab's memory only
// (sessionStorage) and read once: taking it clears it, so a reload, the back button or a second
// mount never sends it again. It is kept with its therapist and never given to another one; the login page
// clears it. Never in the URL: the text may hold patient details. Never logged. Browser only.

const KEY = "tb_assistant_first_message";
/** A mark with no text in it: the chat was emptied because another therapist logged in. */
const SWITCHED = "tb_assistant_switched";

/** True when the message is kept for the next screen. */
export function putHandoff(text: string, owner: string): boolean {
  try {
    sessionStorage.setItem(KEY, JSON.stringify({ owner, text }));
    return true;
  } catch {
    return false;
  }
}

/** The handed-off message of this therapist, or null. Reads and clears in one step. Another therapist's is
 * dropped, and the chat says so (takeSwitched). */
export function takeHandoff(owner: string): string | null {
  try {
    const kept = sessionStorage.getItem(KEY);
    sessionStorage.removeItem(KEY);
    const handoff = JSON.parse(kept ?? "null");
    if (!handoff?.text?.trim()) return null;
    if (handoff.owner === owner) return handoff.text;
    putSwitched();
    return null;
  } catch {
    return null;
  }
}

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
export function clearHandoff(): void {
  try {
    sessionStorage.removeItem(KEY);
    sessionStorage.removeItem(SWITCHED);
  } catch {
    // no storage: nothing was kept
  }
}
