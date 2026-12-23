// The shared message box, with a fake dictation object: what each button does, and what stops dictation.
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";

import { mount, textOf } from "../test/mini-react";

// The recording row holds the sound strip, which uses hooks.
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  ...(await import("../test/mini-react")).hooks,
}));
import type { SpeechInput } from "../lib/useSpeechInput";
const { Composer } = await import("./Composer");

type Screen = ReturnType<typeof mount>;
const dictation = (over: Partial<SpeechInput> = {}): SpeechInput => ({
  supported: true,
  listening: false,
  seconds: 0,
  error: null,
  audioStarted: false,
  start: vi.fn(),
  confirm: vi.fn(),
  cancel: vi.fn(),
  dismissError: vi.fn(),
  ...over,
});
const setup = (speech: SpeechInput, over: Partial<Parameters<typeof Composer>[0]> = {}) => {
  const calls: string[] = [];
  (speech.cancel as ReturnType<typeof vi.fn>).mockImplementation(() => calls.push("cancel"));
  const onSend = vi.fn(() => calls.push("send"));
  const screen = mount(<Composer id="m" value="שלום" onChange={() => {}} onSend={onSend} maxLength={50} dictation={speech} sendLabel="שליחה" {...over} />);
  return { screen, calls, onSend };
};
const area = (screen: Screen) => screen.nodes().find((n) => n.type === "textarea")!;

describe("the shared composer", () => {
  it("test_send_stops_dictation_first_then_sends", () => {
    const { screen, calls } = setup(dictation());
    screen.click("שליחה");
    expect(calls).toEqual(["cancel", "send"]);
  });

  it("test_enter_stops_dictation_first_then_sends", () => {
    const { screen, calls } = setup(dictation());
    const event = { key: "Enter", shiftKey: false, nativeEvent: {}, preventDefault: vi.fn() };
    (area(screen).props.onKeyDown as (e: object) => void)(event);
    expect(calls).toEqual(["cancel", "send"]);
    expect(event.preventDefault).toHaveBeenCalled();
  });

  it("does not send on Shift+Enter", () => {
    const { screen, onSend } = setup(dictation());
    (area(screen).props.onKeyDown as (e: object) => void)({ key: "Enter", shiftKey: true, nativeEvent: {}, preventDefault: vi.fn() });
    expect(onSend).not.toHaveBeenCalled();
  });

  it("test_waiting_makes_the_field_read_only_and_turns_off_mic_and_send", () => {
    const { screen } = setup(dictation(), { waiting: true });
    expect(area(screen).props.readOnly).toBe(true);
    expect(screen.find("הכתבה בקול")!.props.disabled).toBe(true);
    expect(screen.find("שליחה")!.props.disabled).toBe(true);
  });

  it("test_no_mic_when_dictation_is_unsupported", () => {
    const { screen } = setup(dictation({ supported: false }));
    expect(screen.find("הכתבה בקול")).toBeUndefined();
    expect(screen.find("שליחה")).toBeDefined();
  });

  it("test_recording_row_buttons_call_confirm_and_cancel_and_show_the_time", () => {
    const speech = dictation({ listening: true, seconds: 75 });
    const { screen } = setup(speech);
    expect(textOf(screen.nodes().find((n) => String(n.props.className).includes("timer"))!)).toBe("1:15");
    screen.click("סיום ההכתבה");
    screen.click("ביטול ההכתבה");
    expect(speech.confirm).toHaveBeenCalledTimes(1);
    expect(speech.cancel).toHaveBeenCalledTimes(1);
  });

  it("shows the dictation error in an alert", () => {
    const { screen } = setup(dictation({ error: "ההכתבה לא זמינה כרגע." }));
    const alert = screen.nodes().find((n) => n.props.role === "alert")!;
    expect(textOf(alert)).toBe("ההכתבה לא זמינה כרגע.");
  });
});

const read = (name: string) => readFileSync(new URL(name, import.meta.url), "utf8");
const named = (screen: Screen, part: string) => screen.nodes().find((n) => String(n.props.className).includes(part))!;
const labels = (screen: Screen) => named(screen, "actions").children.map((c) => (typeof c === "string" ? c : c.props["aria-label"] ?? c.type));

describe("the composer's design", () => {
  it("puts send first, so it is rightmost, and the microphone to its left, at the start side", () => {
    const { screen } = setup(dictation());
    expect(labels(screen)).toEqual(["שליחה", "הכתבה בקול"]);
    expect(read("./Composer.module.css")).toMatch(/\.actions \{[^}]*justify-content: flex-start/);
  });

  it("keeps each button 44px with a 29px face, the two targets side by side", () => {
    const css = read("./SendButton.module.css");
    expect(css).toMatch(/\.send \{[^}]*inline-size: var\(--tap\);[^}]*block-size: var\(--tap\);/);
    expect(css).toMatch(/\.face \{[^}]*inline-size: 29px;[^}]*block-size: 29px;[^}]*border-radius: var\(--radius-badge\);[^}]*background: var\(--harbor\);/);
    expect(read("./Composer.module.css")).toMatch(/\.actions \{[^}]*gap: 0;/);
  });

  it("asks what it can help with, smaller than what is typed", () => {
    const { screen } = setup(dictation());
    expect(area(screen).props.placeholder).toBe("איך אפשר לעזור?");
    const css = read("./Composer.module.css");
    expect(css).toMatch(/\.area::placeholder \{[^}]*color: var\(--stone\);[^}]*font-size: 0\.875rem;/);
    expect(css).toMatch(/\.area \{[^}]*font-size: var\(--text-md\);/);
  });

  it("starts at one line, grows up to five and then scrolls, with no resize handle", () => {
    const { screen } = setup(dictation());
    expect(area(screen).props.rows).toBe(1);
    const css = read("./Composer.module.css");
    expect(css).toMatch(/\.area \{[^}]*max-block-size: calc\(5 \* var\(--leading\)[^}]*overflow-y: auto;[^}]*resize: none;/);
    expect(read("./Composer.tsx")).toContain("box.style.blockSize = `${box.scrollHeight}px`");
  });

  it("while recording, puts V in send's place and X in the microphone's, and V sends nothing", () => {
    const speech = dictation({ listening: true });
    const { screen, onSend } = setup(speech);
    expect(labels(screen)).toEqual(["סיום ההכתבה", "ביטול ההכתבה"]);
    screen.click("סיום ההכתבה");
    expect(speech.confirm).toHaveBeenCalledTimes(1);
    expect(onSend).not.toHaveBeenCalled();
  });
});

describe("send right after the dictation check", () => {
  // The check's place becomes send's place, so the second tap of a double tap lands on send.
  const confirmThenSend = (afterMs: number) => {
    vi.useFakeTimers({ now: 1_000_000 });
    const speech = dictation({ listening: true });
    const onSend = vi.fn();
    // As the hook does: the check ends listening, and send is back in its place.
    (speech.confirm as ReturnType<typeof vi.fn>).mockImplementation(() => (speech.listening = false));
    const screen = mount(<Composer id="m" value="שלום" onChange={() => {}} onSend={onSend} maxLength={50} dictation={speech} sendLabel="שליחה" />);
    screen.click("סיום ההכתבה");
    vi.advanceTimersByTime(afterMs);
    screen.click("שליחה");
    vi.useRealTimers();
    return { onSend, cancel: speech.cancel };
  };

  it.each([0, 300, 599])("is ignored %i ms later, and does not throw away what was heard", (afterMs) => {
    const { onSend, cancel } = confirmThenSend(afterMs);
    expect(onSend).not.toHaveBeenCalled();
    expect(cancel).not.toHaveBeenCalled();
  });

  it("works again 600 ms later", () => {
    expect(confirmThenSend(600).onSend).toHaveBeenCalledTimes(1);
  });
});

describe("the direction of the field", () => {
  it("is right to left while empty, so the placeholder starts at the right, and follows the text once typed", () => {
    expect(area(setup(dictation(), { value: "" }).screen).props.dir).toBe("rtl");
    expect(area(setup(dictation(), { value: "hello" }).screen).props.dir).toBe("auto");
  });
});
