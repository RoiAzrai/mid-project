// Dictation with the browser's own speech recognition (Web Speech API): no package, no call of ours.
// The browser sends the audio to its vendor; it works only on HTTPS or localhost. Interim results are
// not text we keep: only final results are collected, and only the check button puts them in the field.
import { useEffect, useRef, useState } from "react";

import { holdReload } from "./version-reload";

export const DICTATION_LANG = "he-IL";

/** Fixed texts: the browser's own error text is never shown. */
export const DICTATION_MESSAGES = {
  denied: "אין הרשאה למיקרופון. אפשר לאשר אותה בהגדרות הדפדפן.",
  silent: "לא שמענו דבר. נסו שוב.",
  failed: "ההכתבה לא זמינה כרגע.",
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
  start(): void;
  stop(): void;
  abort(): void;
}
export type RecognitionConstructor = new () => Recognition;

export type DictationState = { supported: boolean; listening: boolean; seconds: number; error: string | null };

/** The constructor this browser has, if any. Chrome and Safari still use the prefixed name. */
export function recognitionOf(scope: object): RecognitionConstructor | undefined {
  const found = scope as { SpeechRecognition?: RecognitionConstructor; webkitSpeechRecognition?: RecognitionConstructor };
  return found.SpeechRecognition ?? found.webkitSpeechRecognition;
}

/** What was heard goes after what is already typed, with one space, and never past the limit. */
export function appendDictation(draft: string, heard: string, maxChars: number): string {
  const text = heard.trim();
  if (!text) return draft;
  const before = draft.trimEnd();
  return (before ? `${before} ${text}` : text).slice(0, maxChars);
}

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
  let state: DictationState = { supported: Boolean(ctor), listening: false, seconds: 0, error: null };
  let phase: "idle" | "listening" | "confirming" = "idle";
  let recognition: Recognition | null = null;
  let heard = "";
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
    if (!old) return;
    old.onresult = old.onerror = old.onend = null;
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
    push({ listening: false, seconds: 0, error: message });
  }

  function finish() {
    const text = heard;
    release(false);
    push({ listening: false, seconds: 0 });
    if (text) onCommit(text);
  }

  function open() {
    const next = new ctor!();
    next.lang = DICTATION_LANG;
    next.continuous = false;
    next.interimResults = true;
    next.onresult = (event) => {
      for (let at = event.resultIndex; at < event.results.length; at++) {
        const result = event.results[at];
        if (!result.isFinal) continue; // interim text is never kept
        const text = result[0].transcript.trim();
        if (text) heard = heard ? `${heard} ${text}` : text;
      }
    };
    next.onerror = (event) => {
      if (event.error === "aborted") return;
      // Silence after something was heard is only the end of a turn: onend starts the next one.
      if (event.error === "no-speech" && heard) return;
      fail(event.error);
    };
    // A browser ends a turn after a pause: while the user has not pressed anything, listen again.
    next.onend = () => {
      if (phase === "confirming") return finish();
      if (phase !== "listening") return;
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
      push({ error: null, seconds: 0 });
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
      push({ listening: false });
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
      push({ listening: false, seconds: 0 });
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
  const [state, setState] = useState<DictationState>({ supported: false, listening: false, seconds: 0, error: null });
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
