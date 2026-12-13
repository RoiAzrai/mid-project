// The shared message box, with a fake dictation object: what each button does, and what stops dictation.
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
