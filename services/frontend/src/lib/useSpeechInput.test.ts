// Dictation: the controller runs for real with a fake recognition class and fake timers.
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { FakeRecognition } from "../test/fake-recognition";
import { appendDictation, createDictation, DICTATION_LANG, DICTATION_MESSAGES, recognitionOf, type DictationState, type RecognitionConstructor } from "./useSpeechInput";

const Fake = FakeRecognition as unknown as RecognitionConstructor;
let states: DictationState[];
let committed: string[];
const make = (ctor: RecognitionConstructor | null = Fake) =>
  createDictation(ctor ?? undefined, (state) => states.push(state), (text) => committed.push(text));
const last = () => states[states.length - 1];

beforeEach(() => {
  vi.useFakeTimers();
  FakeRecognition.instances = [];
  states = [];
  committed = [];
});
afterEach(() => vi.useRealTimers());

describe("support", () => {
  it("test_dictation_is_unsupported_without_the_api_and_does_nothing", () => {
    const dictation = make(null);
    expect(dictation.state().supported).toBe(false);
    dictation.start();
    expect(FakeRecognition.instances).toHaveLength(0);
    expect(states).toEqual([]);
  });

  it("finds the standard or the prefixed constructor", () => {
    expect(recognitionOf({})).toBeUndefined();
    expect(recognitionOf({ webkitSpeechRecognition: Fake })).toBe(Fake);
    expect(recognitionOf({ SpeechRecognition: Fake })).toBe(Fake);
  });
});

describe("listening", () => {
  it("asks for Hebrew, one turn at a time, and counts the seconds", () => {
    const dictation = make();
    dictation.start();
    const recognition = FakeRecognition.last();
    expect([recognition.lang, recognition.continuous, recognition.started]).toEqual([DICTATION_LANG, false, 1]);
    expect(DICTATION_LANG).toBe("he-IL");
    expect(dictation.state()).toMatchObject({ listening: true, seconds: 0, error: null });
    vi.advanceTimersByTime(3000);
    expect(dictation.state().seconds).toBe(3);
  });

  it("starts only once while it is listening", () => {
    const dictation = make();
    dictation.start();
    dictation.start();
    expect(FakeRecognition.instances).toHaveLength(1);
  });

  it("test_interim_text_is_never_committed", () => {
    const dictation = make();
    dictation.start();
    FakeRecognition.last().say("שלו", false);
    dictation.confirm();
    expect(committed).toEqual([]);
  });

  it("test_check_commits_the_final_text_once", () => {
    const dictation = make();
    dictation.start();
    FakeRecognition.last().say("שלום", false);
    FakeRecognition.last().say("שלום עולם");
    dictation.confirm();
    expect(committed).toEqual(["שלום עולם"]);
    expect(dictation.state()).toMatchObject({ listening: false, seconds: 0 });
    vi.advanceTimersByTime(5000); // the fallback timer must not commit a second time
    expect(committed).toEqual(["שלום עולם"]);
  });

  it("keeps listening after a pause and joins the turns", () => {
    const dictation = make();
    dictation.start();
    FakeRecognition.last().say("אחד");
    FakeRecognition.last().endTurn();
    expect(FakeRecognition.instances).toHaveLength(2);
    expect(FakeRecognition.instances[1].started).toBe(1);
    FakeRecognition.last().say("שניים");
    dictation.confirm();
    expect(committed).toEqual(["אחד שניים"]);
  });

  it("commits what it has if the browser never reports the end", () => {
    const dictation = make();
    dictation.start();
    const recognition = FakeRecognition.last();
    recognition.stop = () => void recognition.stopped++; // no end event
    recognition.say("שלום");
    dictation.confirm();
    expect(committed).toEqual([]);
    vi.advanceTimersByTime(1500);
    expect(committed).toEqual(["שלום"]);
  });

  it("commits nothing when nothing was heard", () => {
    const dictation = make();
    dictation.start();
    dictation.confirm();
    expect(committed).toEqual([]);
    expect(dictation.state().listening).toBe(false);
  });

  it("test_x_discards_what_was_heard", () => {
    const dictation = make();
    dictation.start();
    FakeRecognition.last().say("שלום");
    dictation.cancel();
    expect(FakeRecognition.last().aborted).toBe(1);
    expect(committed).toEqual([]);
    expect(dictation.state()).toMatchObject({ listening: false, seconds: 0 });
    vi.advanceTimersByTime(5000);
    expect(dictation.state().seconds).toBe(0);
  });

  it("test_cancel_on_unmount_aborts_the_recognition", () => {
    const dictation = make();
    dictation.start();
    dictation.cancel(); // what the hook's cleanup calls
    expect(FakeRecognition.last().aborted).toBe(1);
    const source = readFileSync(new URL("./useSpeechInput.ts", import.meta.url), "utf8");
    expect(source).toMatch(/return \(\) => dictation\.cancel\(\);/);
  });

  it("can start again after a cancel, with a fresh transcript", () => {
    const dictation = make();
    dictation.start();
    FakeRecognition.last().say("ישן");
    dictation.cancel();
    dictation.start();
    FakeRecognition.last().say("חדש");
    dictation.confirm();
    expect(committed).toEqual(["חדש"]);
  });
});

describe("errors", () => {
  it.each([
    ["not-allowed", DICTATION_MESSAGES.denied],
    ["service-not-allowed", DICTATION_MESSAGES.denied],
    ["no-speech", DICTATION_MESSAGES.silent],
    ["network", DICTATION_MESSAGES.failed],
    ["audio-capture", DICTATION_MESSAGES.failed],
    ["something-new", DICTATION_MESSAGES.failed],
  ])("test_dictation_error_%s_shows_a_fixed_text", (code, message) => {
    const dictation = make();
    dictation.start();
    FakeRecognition.last().fail(code);
    expect(dictation.state()).toMatchObject({ listening: false, error: message });
    expect(committed).toEqual([]);
    expect(FakeRecognition.instances).toHaveLength(1); // no restart after an error
  });

  it("has the fixed Hebrew texts", () => {
    expect(DICTATION_MESSAGES).toEqual({
      denied: "אין הרשאה למיקרופון. אפשר לאשר אותה בהגדרות הדפדפן.",
      silent: "לא שמענו דבר. נסו שוב.",
      failed: "ההכתבה לא זמינה כרגע.",
    });
  });

  it("is not an error when the user cancels (the browser reports 'aborted')", () => {
    const dictation = make();
    dictation.start();
    const recognition = FakeRecognition.last();
    dictation.cancel();
    recognition.onerror?.({ error: "aborted" });
    expect(dictation.state().error).toBeNull();
  });

  it("is only the end of a turn when there is silence after something was heard", () => {
    const dictation = make();
    dictation.start();
    FakeRecognition.last().say("שלום");
    FakeRecognition.last().fail("no-speech");
    expect(dictation.state()).toMatchObject({ listening: true, error: null });
    expect(FakeRecognition.instances).toHaveLength(2);
  });

  it("a new start clears the error, and the error can be dismissed", () => {
    const dictation = make();
    dictation.start();
    FakeRecognition.last().fail("not-allowed");
    dictation.dismissError();
    expect(dictation.state().error).toBeNull();
    dictation.start();
    FakeRecognition.last().fail("no-speech");
    dictation.start();
    expect(last().error).toBeNull();
  });

  it("shows the fixed text when the browser throws on start", () => {
    class Broken extends FakeRecognition {
      start() {
        throw new Error("InvalidStateError: raw text");
      }
    }
    const dictation = make(Broken as unknown as RecognitionConstructor);
    dictation.start();
    expect(dictation.state()).toMatchObject({ listening: false, error: DICTATION_MESSAGES.failed });
    expect(JSON.stringify(states)).not.toContain("raw text");
  });
});

describe("test_dictation_respects_the_max_length", () => {
  it("adds the text after what is typed, with one space", () => {
    expect(appendDictation("שלום", "עולם", 100)).toBe("שלום עולם");
    expect(appendDictation("שלום   \n", " עולם ", 100)).toBe("שלום עולם");
    expect(appendDictation("", "עולם", 100)).toBe("עולם");
  });
  it("adds nothing for empty text", () => {
    expect(appendDictation("שלום ", "  ", 100)).toBe("שלום ");
  });
  it("never goes past the limit", () => {
    expect(appendDictation("12345", "67890", 8)).toBe("12345 67");
    expect(appendDictation("", "x".repeat(50), 10)).toHaveLength(10);
  });
});
