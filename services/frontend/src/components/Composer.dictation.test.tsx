// The message box while dictating, and its layout. Only the browser's speech recognition is fake.
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { MESSAGE_MAX_CHARS } from "../lib/assistant";
import { FakeRecognition } from "../test/fake-recognition";
import { flushEffects, mount, textOf } from "../test/mini-react";

vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  ...(await import("../test/mini-react")).hooks,
}));
const { useState } = await import("react");
const { Composer } = await import("./Composer");
const { useSpeechInput } = await import("../lib/useSpeechInput");

const SEND = "שליחה";
const onSend = vi.fn();
function Box() {
  const [draft, setDraft] = useState("");
  const dictation = useSpeechInput({ setDraft, maxChars: MESSAGE_MAX_CHARS });
  return <Composer id="box" value={draft} onChange={setDraft} onSend={onSend} maxLength={MESSAGE_MAX_CHARS} dictation={dictation} sendLabel={SEND} />;
}
type Screen = ReturnType<typeof mount>;
const area = (screen: Screen) => screen.nodes().find((n) => n.type === "textarea")!;
const type = (screen: Screen, value: string) => (area(screen).props.onChange as (e: object) => void)({ target: { value } });

beforeEach(() => onSend.mockClear());
afterEach(() => vi.unstubAllGlobals());

describe("dictation in the message box", () => {
  const MIC = "הכתבה בקול";
  const CANCEL = "ביטול ההכתבה";
  const FINISH = "סיום ההכתבה";
  const hasClass = (node: ReturnType<Screen["nodes"]>[number], name: string) => String(node.props.className ?? "").includes(name);
  const supported = () => {
    vi.stubGlobal("webkitSpeechRecognition", FakeRecognition);
    FakeRecognition.instances = [];
    const screen = mount(<Box />);
    screen.nodes(); // the first render queues the effect
    flushEffects();
    return screen;
  };

  it("shows no microphone when the browser has no speech recognition", () => {
    const screen = mount(<Box />);
    screen.nodes();
    flushEffects();
    expect(screen.find(MIC)).toBeUndefined();
  });

  it("test_send_sits_before_the_mic_in_the_actions_row", () => {
    const screen = supported();
    const mic = screen.find(MIC)!;
    expect([mic.props["aria-label"], mic.props.title]).toEqual([MIC, MIC]);
    const actions = screen.nodes().find((n) => hasClass(n, "actions"))!;
    expect(actions.children.map((c) => (typeof c === "string" ? c : c.props["aria-label"]))).toEqual([SEND, MIC]);
    const css = readFileSync(new URL("./Composer.module.css", import.meta.url), "utf8");
    expect(css).toMatch(/\.mic \{[^}]*inline-size: var\(--tap\)[^}]*border: 0;[^}]*background: transparent;/);
  });

  it("test_recording_row_has_cancel_wave_timer_and_check", () => {
    const screen = supported();
    screen.click(MIC);
    expect(FakeRecognition.last().lang).toBe("he-IL");
    expect(area(screen)).toBeUndefined();
    const row = screen.nodes().find((n) => hasClass(n, "recording"))!;
    const kinds = row.children.map((c) => (typeof c === "string" ? c : hasClass(c, "wave") ? "wave" : hasClass(c, "timer") ? "timer" : c.props["aria-live"] ?? "?"));
    expect(kinds).toEqual(["wave", "timer", "polite"]);
    const buttons = screen.nodes().find((n) => hasClass(n, "actions"))!;
    expect(buttons.children.map((c) => (typeof c === "string" ? c : c.props["aria-label"]))).toEqual([FINISH, CANCEL]);
    const wave = screen.nodes().find((n) => hasClass(n, "wave"))!;
    // The live strip is painted on a canvas that sits inside a layout-neutral wrapper, not 40 fixed elements.
    expect(wave.type).toBe("div");
    expect(wave.children.map((c) => (typeof c === "string" ? c : c.type))).toEqual(["canvas"]);
    expect(wave.props["aria-hidden"]).toBe("true");
    expect(textOf(screen.nodes().find((n) => hasClass(n, "timer"))!)).toBe("0:00");
    expect(textOf(screen.nodes().find((n) => n.props["aria-live"] === "polite")!)).toBe("מקשיב");
    expect(screen.find(MIC)).toBeUndefined();
    expect(screen.find(SEND)).toBeUndefined();
  });

  it("test_wave_uses_the_send_button_colour_and_stands_still_for_reduced_motion", () => {
    const css = readFileSync(new URL("./Composer.module.css", import.meta.url), "utf8");
    expect(css).toMatch(/\.wave \{[^}]*color: var\(--harbor\)/); // the canvas paints in its own text colour
    expect(css).not.toMatch(/--clay|\bred\b/);
    // Reduced motion is handled where the animation is: see voice-wave.test.ts (no frame loop, no microphone).
    expect(readFileSync(new URL("../lib/voice-wave.ts", import.meta.url), "utf8")).toContain("prefers-reduced-motion: reduce");
  });

  // Named: a canvas's pixel size (css size times the pixel ratio) must never feed back into the layout.
  it("test_wave_canvas_cannot_change_the_layout", () => {
    const css = readFileSync(new URL("./Composer.module.css", import.meta.url), "utf8");
    const rule = (name: string) => new RegExp(`\\.${name} \\{([^}]*)\\}`).exec(css)![1];
    const wrapper = rule("wave");
    for (const part of [/position: relative;/, /flex: 1 1 0;/, /min-inline-size: 0;/, /block-size: 32px;/, /overflow: hidden;/]) expect(wrapper).toMatch(part);
    const canvas = rule("canvas");
    for (const part of [/position: absolute;/, /inset: 0;/, /inline-size: 100%;/, /block-size: 100%;/, /display: block;/]) expect(canvas).toMatch(part);
    // Every flex or grid box above it can shrink below its content.
    expect(rule("box")).toMatch(/grid-template-columns: minmax\(0, 1fr\);/);
    expect(rule("box")).toMatch(/min-inline-size: 0;/);
    expect(rule("recording")).toMatch(/min-inline-size: 0;/);
    // The painter measures the wrapper, and sets the canvas pixels only when they change.
    const source = readFileSync(new URL("./VoiceWave.tsx", import.meta.url), "utf8");
    expect(source).toMatch(/wrapper\.clientWidth/);
    expect(source).not.toMatch(/canvas\.clientWidth|canvas\.clientHeight/);
    expect(source).toMatch(/if \(canvas\.width !== pixelsWide \|\| canvas\.height !== pixelsHigh\)/);
  });

  it("test_check_puts_the_text_in_the_field_after_what_is_there_and_sends_nothing", () => {
    const screen = supported();
    type(screen, "שלום");
    screen.click(MIC);
    FakeRecognition.last().say("עולם יפה");
    screen.click(FINISH);
    expect(area(screen).props.value).toBe("שלום עולם יפה");
    expect(onSend).not.toHaveBeenCalled(); // dictation never sends
    expect(screen.find(MIC)).toBeDefined();
  });

  it("test_x_leaves_the_field_as_it_was", () => {
    const screen = supported();
    type(screen, "שלום");
    screen.click(MIC);
    FakeRecognition.last().say("עולם");
    screen.click(CANCEL);
    expect(area(screen).props.value).toBe("שלום");
    expect(FakeRecognition.last().aborted).toBe(1);
    expect(onSend).not.toHaveBeenCalled(); // dictation never sends
  });

  it("test_dictated_question_gets_a_question_mark_and_typed_text_does_not", () => {
    const screen = supported();
    type(screen, "מה קרה");
    expect(area(screen).props.value).toBe("מה קרה");
    type(screen, "");
    screen.click(MIC);
    FakeRecognition.last().say("מתי הפגישה הבאה");
    screen.click(FINISH);
    expect(area(screen).props.value).toBe("מתי הפגישה הבאה?");
    expect(onSend).not.toHaveBeenCalled(); // dictation never sends
  });

  it.each([
    ["not-allowed", "אין הרשאה למיקרופון. אפשר לאשר אותה בהגדרות הדפדפן."],
    ["no-speech", "לא שמענו דבר. נסו שוב."],
    ["network", "ההכתבה לא זמינה כרגע."],
  ])("test_dictation_error_%s_is_a_fixed_alert", (code, message) => {
    const screen = supported();
    type(screen, "נשמר");
    screen.click(MIC);
    FakeRecognition.last().fail(code);
    expect(screen.nodes().filter((n) => n.props.role === "alert").map(textOf).join("")).toBe(message);
    expect(area(screen).props.value).toBe("נשמר");
  });

  it("test_dictation_respects_the_max_length_in_the_box", () => {
    const screen = supported();
    type(screen, "א".repeat(MESSAGE_MAX_CHARS - 3));
    screen.click(MIC);
    FakeRecognition.last().say("בבבבבבבב");
    screen.click(FINISH);
    expect((area(screen).props.value as string).length).toBe(MESSAGE_MAX_CHARS);
  });
});
