// Enter sends and Shift+Enter is a new line, in every message box. Used in the browser too.

type KeyEventLike = {
  key: string;
  shiftKey: boolean;
  /** 229 is what some browsers report while an IME is composing. */
  keyCode?: number;
  nativeEvent?: { isComposing?: boolean };
  isComposing?: boolean;
};

/** True for a plain Enter that is meant as "send": not Shift+Enter, not a key press that ends an IME composition. */
export function isSendKey(event: KeyEventLike): boolean {
  if (event.key !== "Enter" || event.shiftKey) return false;
  if (event.isComposing || event.nativeEvent?.isComposing || event.keyCode === 229) return false;
  return true;
}
