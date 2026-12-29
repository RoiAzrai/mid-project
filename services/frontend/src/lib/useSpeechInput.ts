// Dictation with the browser's own speech recognition (Web Speech API): no package, no call of ours.
// The browser sends the audio to its vendor; it works only on HTTPS or localhost. Interim results are
// not kept by themselves: final results are collected, the last interim text is the fallback when a turn
// ends without a final one, and only the check button puts the text in the field.
import { useEffect, useRef, useState } from "react";

import { withQuestionMark } from "./question-mark";
import { holdReload } from "./version-reload";

export const DICTATION_LANG = "he-IL";

/** Fixed texts: the browser's own error text is never shown. */
export const DICTATION_MESSAGES = {
  denied: "אין הרשאה למיקרופון. אפשר לאשר אותה בהגדרות הדפדפן.",
  silent: "לא שמענו דבר. נסו שוב.",
  failed: "ההכתבה לא זמינה כרגע.",
  /** The check was pressed and nothing was heard, not even an interim guess. */
  nothing: "לא נשמע דיבור. נסו שוב.",
} as const;

/** The few parts of the API that are used. The standard types are not in TypeScript's dom library. */
type Alternative = { transcript: string };
type RecognitionResult = { isFinal: boolean; [index: number]: Alternative };
export type RecognitionEvent = { resultIndex: number; results: ArrayLike<RecognitionResult> };
export interface Recognition {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((event: RecognitionEvent) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  /** The browser has the microphone and is listening: only then does the real sound strip open its own stream. */
  onaudiostart: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}
export type RecognitionConstructor = new () => Recognition;

export type DictationState = { supported: boolean; listening: boolean; seconds: number; error: string | null; audioStarted: boolean };

/** The constructor this browser has, if any. Chrome and Safari still use the prefixed name. */
export function recognitionOf(scope: object): RecognitionConstructor | undefined {
  const found = scope as { SpeechRecognition?: RecognitionConstructor; webkitSpeechRecognition?: RecognitionConstructor };
  return found.SpeechRecognition ?? found.webkitSpeechRecognition;
}

/** What was heard goes after what is already typed, with one space, and never past the limit.
 * A question gets its question mark here: this is the whole dictation, from the microphone to the check. */
export function appendDictation(draft: string, heard: string, maxChars: number): string {
  const text = withQuestionMark(heard.trim());
  if (!text) return draft;
  const before = draft.trimEnd();
  return (before ? `${before} ${text}` : text).slice(0, maxChars);
}

/** An error code as a log word: lowercase letters and dashes only, anything else is "other". Never text. */
export const errorCodeOf = (code: unknown): string => (typeof code === "string" && /^[a-z-]{1,30}$/.test(code) ? code : "other");

/** Longest wait for the last result after the check button; then what was heard so far is used. */
const FINISH_WAIT_MS = 1500;

export type Dictation = {
  state: () => DictationState;
  start: () => void;
  /** The check: stop listening and hand over what was heard. */
  confirm: () => void;
  /** The X, a send, a chip, leaving the page: stop and throw away what was heard. */
  cancel: () => void;
  dismissError: () => void;
};

/** One dictation at a time. No React in it, so it is tested with a fake recognition class. */
export function createDictation(
  ctor: RecognitionConstructor | undefined,
  onState: (state: DictationState) => void,
  onCommit: (heard: string) => void,
): Dictation {
  let state: DictationState = { supported: Boolean(ctor), listening: false, seconds: 0, error: null, audioStarted: false };
  let phase: "idle" | "listening" | "confirming" = "idle";
  let recognition: Recognition | null = null;
  let heard = "";
  // The last interim text of the turn that is running: a phone may end a turn without a final result.
  let interim = "";
  let ticker: ReturnType<typeof setInterval> | undefined;
  let fallback: ReturnType<typeof setTimeout> | undefined;
  // A new version waits while dictation runs (version-reload.ts): taken at start, let go on every way out.
  let letGo: (() => void) | undefined;

  const push = (patch: Partial<DictationState>) => {
    state = { ...state, ...patch };
    onState(state);
  };

  /** Detach first, so the events an abort causes are not read as the user's. */
  function release(abort: boolean) {
    clearInterval(ticker);
    clearTimeout(fallback);
    letGo?.();
    letGo = undefined;
    const old = recognition;
    recognition = null;
    phase = "idle";
    heard = "";
    interim = "";
    if (!old) return;
    old.onresult = old.onerror = old.onend = old.onaudiostart = null;
    if (abort) {
      try {
        old.abort();
      } catch {
        // already stopped
      }
    }
  }

  function fail(code: string) {
    release(true);
    const message = code === "not-allowed" || code === "service-not-allowed" ? DICTATION_MESSAGES.denied : code === "no-speech" ? DICTATION_MESSAGES.silent : DICTATION_MESSAGES.failed;
    push({ listening: false, seconds: 0, audioStarted: false, error: message });
  }

  /** What was heard: the final results, then an interim guess of a turn that never got its final result. */
  const heardText = () => (interim ? (heard ? `${heard} ${interim}` : interim) : heard);

  function finish() {
    const text = heardText();
    release(false);
    // Nothing at all: say so, instead of a quiet return to the field.
    push({ listening: false, seconds: 0, audioStarted: false, error: text ? null : DICTATION_MESSAGES.nothing });
    if (text) onCommit(text);
  }

  function open() {
    const next = new ctor!();
    next.lang = DICTATION_LANG;
    next.continuous = false;
    next.interimResults = true;
    next.onaudiostart = () => push({ audioStarted: true });
    next.onresult = (event) => {
      // Only the newest interim text counts, and a final result replaces it.
      interim = "";
      for (let at = event.resultIndex; at < event.results.length; at++) {
        const result = event.results[at];
        const text = result[0].transcript.trim();
        if (!text) continue;
        if (result.isFinal) heard = heard ? `${heard} ${text}` : text;
        else interim = text;
      }
    };
    next.onerror = (event) => {
      // The code only, never a transcript: it tells a phone's silent failure from a refusal.
      console.debug("dictation error", errorCodeOf(event.error));
      if (event.error === "aborted") return;
      // Silence after something was heard is only the end of a turn: onend starts the next one.
      if (event.error === "no-speech" && heardText()) return;
      fail(event.error);
    };
    // A browser ends a turn after a pause: while the user has not pressed anything, listen again.
    next.onend = () => {
      if (phase === "confirming") return finish();
      if (phase !== "listening") return;
      // The turn ended without a final result: its interim guess is kept, and the next turn starts clean.
      if (interim) heard = heardText();
      interim = "";
      try {
        open();
      } catch {
        fail("");
      }
    };
    recognition = next;
    next.start();
  }

  return {
    state: () => state,
    start() {
      if (!ctor || phase !== "idle") return;
      heard = "";
      interim = "";
      push({ error: null, seconds: 0, audioStarted: false });
      try {
        phase = "listening";
        letGo = holdReload();
        open();
      } catch {
        return fail("");
      }
      ticker = setInterval(() => push({ seconds: state.seconds + 1 }), 1000);
      push({ listening: true });
    },
    confirm() {
      if (phase !== "listening" || !recognition) return;
      phase = "confirming";
      clearInterval(ticker);
      push({ listening: false, audioStarted: false });
      fallback = setTimeout(finish, FINISH_WAIT_MS);
      try {
        recognition.stop();
      } catch {
        finish();
      }
    },
    cancel() {
      if (phase === "idle") return;
      release(true);
      push({ listening: false, seconds: 0, audioStarted: false });
    },
    dismissError() {
      if (state.error) push({ error: null });
    },
  };
}

export type SpeechInput = DictationState & {
  start: () => void;
  confirm: () => void;
  cancel: () => void;
  dismissError: () => void;
};

/** Dictation into a text box. `setDraft` is the box's state setter: the heard text is added to what is there. */
export function useSpeechInput({ setDraft, maxChars }: { setDraft: (update: (draft: string) => string) => void; maxChars: number }): SpeechInput {
  const [state, setState] = useState<DictationState>({ supported: false, listening: false, seconds: 0, error: null, audioStarted: false });
  const control = useRef<Dictation | null>(null);
  // Not at render time: the server has no microphone, and the first browser render must match it.
  useEffect(() => {
    const dictation = createDictation(recognitionOf(globalThis), setState, (heard) => setDraft((draft) => appendDictation(draft, heard, maxChars)));
    control.current = dictation;
    setState(dictation.state());
    return () => dictation.cancel();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return {
    ...state,
    start: () => control.current?.start(),
    confirm: () => control.current?.confirm(),
    cancel: () => control.current?.cancel(),
    dismissError: () => control.current?.dismissError(),
  };
}
