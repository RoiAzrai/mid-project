// A first message handed from the home page to the assistant screen. In the tab's memory only
// (sessionStorage) and read once: taking it clears it, so a reload, the back button or a second
// mount never sends it again. Never in the URL: the text may hold patient details. Never logged.
// Browser only.

const KEY = "tb_assistant_first_message";

/** True when the message is kept for the next screen. */
export function putHandoff(text: string): boolean {
  try {
    sessionStorage.setItem(KEY, text);
    return true;
  } catch {
    return false;
  }
}

/** The handed-off message, or null. Reads and clears in one step. */
export function takeHandoff(): string | null {
  try {
    const text = sessionStorage.getItem(KEY);
    sessionStorage.removeItem(KEY);
    return text && text.trim() ? text : null;
  } catch {
    return null;
  }
}
