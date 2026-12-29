// Dictation: the controller runs for real with a fake recognition class and fake timers.
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { FakeRecognition } from "../test/fake-recognition";
import { appendDictation, createDictation, DICTATION_LANG, DICTATION_MESSAGES, errorCodeOf, recognitionOf, type DictationState, type RecognitionConstructor } from "./useSpeechInput";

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

  it("test_interim_text_is_not_committed_while_a_final_result_can_still_replace_it", () => {
    const dictation = make();
    dictation.start();
    FakeRecognition.last().say("שלו", false);
    expect(committed).toEqual([]);
    FakeRecognition.last().say("שלום", true);
    dictation.confirm();
    expect(committed).toEqual(["שלום"]); // the final text, not "שלו שלום"
  });

  it("test_the_last_interim_text_is_committed_when_no_final_result_came", () => {
    const dictation = make();
    dictation.start();
    FakeRecognition.last().say("של", false);
    FakeRecognition.last().say("שלום עולם", false);
    dictation.confirm();
    expect(committed).toEqual(["שלום עולם"]);
    expect(dictation.state().error).toBeNull();
  });

  it("test_a_trailing_interim_text_is_added_after_the_final_ones", () => {
    const dictation = make();
    dictation.start();
    FakeRecognition.last().say("אחד");
    FakeRecognition.last().say("שניים", false);
    dictation.confirm();
    expect(committed).toEqual(["אחד שניים"]);
  });

  it("test_an_interim_text_of_a_turn_that_ended_by_itself_is_kept_for_the_next_turns", () => {
    const dictation = make();
    dictation.start();
    FakeRecognition.last().say("אחד", false);
    FakeRecognition.last().endTurn(); // the phone ends the turn with no final result
    FakeRecognition.last().say("שניים");
    dictation.confirm();
    expect(committed).toEqual(["אחד שניים"]);
  });

  it("test_an_interim_text_is_not_carried_into_a_new_dictation", () => {
    const dictation = make();
    dictation.start();
    FakeRecognition.last().say("ישן", false);
    dictation.cancel();
    dictation.start();
    FakeRecognition.last().say("חדש");
    dictation.confirm();
    expect(committed).toEqual(["חדש"]);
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

  it("test_nothing_heard_shows_a_visible_message_and_commits_nothing", () => {
    const dictation = make();
    dictation.start();
    dictation.confirm();
    expect(committed).toEqual([]);
    expect(dictation.state()).toMatchObject({ listening: false, error: DICTATION_MESSAGES.nothing });
    expect(DICTATION_MESSAGES.nothing).toBe("לא נשמע דיבור. נסו שוב.");
  });

  it("test_nothing_heard_shows_the_message_also_when_the_browser_never_reports_the_end", () => {
    const dictation = make();
    dictation.start();
    const recognition = FakeRecognition.last();
    recognition.stop = () => void recognition.stopped++;
    dictation.confirm();
    vi.advanceTimersByTime(1500);
    expect(dictation.state().error).toBe(DICTATION_MESSAGES.nothing);
  });

  it("test_the_message_is_gone_on_a_new_start_and_when_text_was_heard", () => {
    const dictation = make();
    dictation.start();
    dictation.confirm();
    dictation.start();
    expect(dictation.state().error).toBeNull();
    FakeRecognition.last().say("שלום");
    dictation.confirm();
    expect(dictation.state().error).toBeNull();
  });

  it("test_the_wave_may_open_its_microphone_only_after_the_audio_start", () => {
    const dictation = make();
    dictation.start();
    expect(dictation.state().audioStarted).toBe(false);
    FakeRecognition.last().audioStart();
    expect(dictation.state().audioStarted).toBe(true);
    dictation.confirm();
    expect(dictation.state().audioStarted).toBe(false);
    dictation.start();
    expect(dictation.state().audioStarted).toBe(false); // a new dictation waits for its own audio start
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
      nothing: "לא נשמע דיבור. נסו שוב.",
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

describe("error codes are logged, never text", () => {
  it("test_onerror_logs_the_code_only", () => {
    const debug = vi.spyOn(console, "debug").mockImplementation(() => {});
    const dictation = make();
    dictation.start();
    FakeRecognition.last().say("טקסט רגיש של מטופל");
    FakeRecognition.last().fail("audio-capture");
    FakeRecognition.instances = [];
    dictation.start();
    FakeRecognition.last().fail("Some Raw Text, with a patient name");
    expect(debug.mock.calls).toEqual([
      ["dictation error", "audio-capture"],
      ["dictation error", "other"],
    ]);
    expect(JSON.stringify(debug.mock.calls)).not.toContain("רגיש");
    debug.mockRestore();
  });

  it("maps any code to a plain word", () => {
    expect([errorCodeOf("no-speech"), errorCodeOf("x y"), errorCodeOf(5), errorCodeOf(undefined)]).toEqual(["no-speech", "other", "other", "other"]);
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

describe("the question mark after dictation", () => {
  /** As the hook does it: each commit goes into the draft. */
  const dictate = (draft: string, talk: (dictation: ReturnType<typeof make>) => void) => {
    const dictation = make();
    dictation.start();
    talk(dictation);
    dictation.confirm();
    return committed.reduce((text, heard) => appendDictation(text, heard, 100), draft);
  };

  it("test_the_mark_comes_once_at_the_end_of_all_the_turns", () => {
    expect(
      dictate("", () => {
        FakeRecognition.last().say("מתי הפגישה", false);
        FakeRecognition.last().say("מתי הפגישה");
        FakeRecognition.last().endTurn();
        FakeRecognition.last().say("הבאה שלי");
      }),
    ).toBe("מתי הפגישה הבאה שלי?");
  });

  it("test_an_interim_only_question_gets_the_mark", () => {
    expect(dictate("", () => FakeRecognition.last().say("מה שלומך", false))).toBe("מה שלומך?");
  });

  it("test_a_final_result_that_comes_twice_does_not_double_the_mark", () => {
    const text = dictate("", () => {
      FakeRecognition.last().say("מה שלומך");
      FakeRecognition.last().say("מה שלומך");
    });
    expect(text.match(/\?/g)).toHaveLength(1);
    expect(text.endsWith("?")).toBe(true);
  });

  it("test_a_later_turn_that_starts_with_an_opener_is_not_a_question", () => {
    expect(
      dictate("", () => {
        FakeRecognition.last().say("אני לא יודע");
        FakeRecognition.last().endTurn();
        FakeRecognition.last().say("מה לעשות");
      }),
    ).toBe("אני לא יודע מה לעשות");
  });

  it("test_only_the_dictated_text_is_checked_and_typed_text_is_kept", () => {
    expect(appendDictation("שלום", "מתי הפגישה", 100)).toBe("שלום מתי הפגישה?");
    expect(appendDictation("מה קרה", "אתמול בערב", 100)).toBe("מה קרה אתמול בערב");
    expect(appendDictation("מה שלומך?", "מתי הפגישה", 100)).toBe("מה שלומך? מתי הפגישה?");
  });

  // Accepted misses: the rule sees one dictation, not what is already in the box.
  it("test_known_miss_the_text_before_the_dictation_is_not_looked_at", () => {
    expect(appendDictation("אני לא יודע", "מתי הפגישה", 100)).toBe("אני לא יודע מתי הפגישה?");
    expect(appendDictation(appendDictation("", "מה קרה", 100), "אתמול בערב", 100)).toBe("מה קרה? אתמול בערב");
  });

  it("test_nothing_heard_or_a_cancel_adds_no_mark", () => {
    expect(appendDictation("מה קרה", " ", 100)).toBe("מה קרה");
    expect(dictate("מה קרה", (dictation) => {
      FakeRecognition.last().say("מתי הפגישה");
      dictation.cancel();
    })).toBe("מה קרה");
  });

  it("test_the_mark_never_goes_past_the_limit", () => {
    expect(appendDictation("", "מה קרה", 7)).toBe("מה קרה?");
    expect(appendDictation("", "מה קרה", 6)).toBe("מה קרה");
  });
});
