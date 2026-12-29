// The home page box. The real component runs with a fake router and fake sessionStorage.
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { MESSAGE_MAX_CHARS } from "../../lib/assistant";
import { READY_QUESTIONS } from "../../lib/ready-questions";
import { FakeRecognition } from "../../test/fake-recognition";
import { flushEffects, mount, textOf } from "../../test/mini-react";

vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  ...(await import("../../test/mini-react")).hooks,
}));
const push = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));

const { AskAssistant, HANDOFF_FAILED } = await import("./AskAssistant");

const KEY = "tb_assistant_first_message";
const SEND = "שליחה";
type Screen = ReturnType<typeof mount>;
const area = (screen: Screen) => screen.nodes().find((n) => n.type === "textarea")!;
const type = (screen: Screen, value: string) => (area(screen).props.onChange as (e: object) => void)({ target: { value } });
const press = (screen: Screen, over: object = {}) => {
  const event = { key: "Enter", shiftKey: false, nativeEvent: {}, preventDefault: vi.fn(), ...over };
  (area(screen).props.onKeyDown as (e: object) => void)(event);
  return event;
};

let store: Map<string, string>;
let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
  push.mockReset();
  store = new Map();
  vi.stubGlobal("sessionStorage", {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  });
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
});

describe("the assistant box on the home page", () => {
  it("has a label for screen readers, and nothing points at a hint", () => {
    const screen = mount(<AskAssistant owner="therapist-demo" />);
    const label = screen.nodes().find((n) => n.type === "label")!;
    expect(textOf(label)).toBe("Togepy, העוזר האישי");
    expect(label.props.htmlFor).toBe(area(screen).props.id);
    expect(area(screen).props["aria-describedby"]).toBeUndefined();
  });

  it("hands the message over and goes to the assistant, with the button", () => {
    const screen = mount(<AskAssistant owner="therapist-demo" />);
    type(screen, "  שאלה על נועה  ");
    screen.click(SEND);
    expect(JSON.parse(store.get(KEY)!)).toEqual({ owner: "therapist-demo", text: "שאלה על נועה" });
    expect(push).toHaveBeenCalledWith("/therapist/assistant");
  });

  it("does the same on Enter", () => {
    const screen = mount(<AskAssistant owner="therapist-demo" />);
    type(screen, "שאלה");
    expect(press(screen).preventDefault).toHaveBeenCalled();
    expect(JSON.parse(store.get(KEY)!)).toEqual({ owner: "therapist-demo", text: "שאלה" });
    expect(push).toHaveBeenCalledTimes(1);
  });

  it("never puts the message in the URL", () => {
    const screen = mount(<AskAssistant owner="therapist-demo" />);
    type(screen, "נועה דמו, שינה");
    screen.click(SEND);
    expect(push.mock.calls).toEqual([["/therapist/assistant"]]);
  });

  it("keeps Shift+Enter as a new line and ignores IME composition", () => {
    const screen = mount(<AskAssistant owner="therapist-demo" />);
    type(screen, "שאלה");
    expect(press(screen, { shiftKey: true }).preventDefault).not.toHaveBeenCalled();
    expect(press(screen, { nativeEvent: { isComposing: true } }).preventDefault).not.toHaveBeenCalled();
    expect(press(screen, { keyCode: 229 }).preventDefault).not.toHaveBeenCalled();
    expect(push).not.toHaveBeenCalled();
    expect(store.size).toBe(0);
  });

  it.each(["", "  \n "])("does nothing for an empty message (%j)", (text) => {
    const screen = mount(<AskAssistant owner="therapist-demo" />);
    type(screen, text);
    screen.click(SEND);
    press(screen);
    expect(push).not.toHaveBeenCalled();
    expect(store.size).toBe(0);
  });

  it("makes no request of its own", () => {
    const screen = mount(<AskAssistant owner="therapist-demo" />);
    type(screen, "שאלה");
    screen.click(SEND);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("stays on the page with a fixed message when the message cannot be kept", () => {
    vi.stubGlobal("sessionStorage", {
      setItem: () => {
        throw new Error("blocked");
      },
    });
    const screen = mount(<AskAssistant owner="therapist-demo" />);
    type(screen, "שאלה");
    screen.click(SEND);
    expect(push).not.toHaveBeenCalled();
    expect(screen.nodes().filter((n) => n.props.role === "alert").map(textOf).join("")).toBe(HANDOFF_FAILED);
  });
});

describe("the home page shows the ready questions", () => {
  const QUESTIONS = ["מה היום שלי?", "מי המטופל הבא?", "אילו סיכומים מהשבוע מחכים לאישור?", "מה הנוהל לביטול פגישה?"];
  const group = (screen: Screen) => screen.nodes().find((n) => n.props.role === "group" && n.props["aria-label"] === "שאלות מוכנות");

  // Named: replaces test_home_page_has_no_ready_questions_and_no_hint. The hint line stays removed.
  it("test_home_page_shows_ready_questions_and_no_hint", () => {
    const screen = mount(<AskAssistant owner="therapist-demo" />);
    expect(group(screen)!.children.map(textOf)).toEqual(QUESTIONS);
    expect(screen.text()).not.toContain("לשליחה");
    expect(screen.nodes().some((n) => n.type === "code")).toBe(false);
    expect(area(screen)).toBeDefined();
    const source = readFileSync(new URL("./AskAssistant.tsx", import.meta.url), "utf8");
    expect(source).not.toMatch(/SendHint/);
    expect(source).toContain("questions={READY_QUESTIONS}");
  });

  it.each(QUESTIONS)("test_home_chip_hands_off_its_question_once: %s", (question) => {
    const screen = mount(<AskAssistant owner="therapist-demo" />);
    screen.click(question);
    expect(JSON.parse(store.get(KEY)!)).toEqual({ owner: "therapist-demo", text: question });
    expect(push).toHaveBeenCalledTimes(1);
    expect(push).toHaveBeenCalledWith("/therapist/assistant");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("test_home_chip_shows_the_fixed_error_when_the_handoff_fails", () => {
    vi.stubGlobal("sessionStorage", { getItem: () => null, removeItem: () => {}, setItem: () => { throw new Error("full"); } });
    const screen = mount(<AskAssistant owner="therapist-demo" />);
    screen.click(QUESTIONS[0]);
    expect(push).not.toHaveBeenCalled();
    expect(screen.nodes().filter((n) => n.props.role === "alert").map(textOf).join("")).toBe(HANDOFF_FAILED);
  });

  it("test_chips_wrap_and_never_scroll_sideways", () => {
    const css = readFileSync(new URL("../../components/ReadyQuestions.module.css", import.meta.url), "utf8");
    expect(css).toMatch(/\.list \{[^}]*flex-wrap: wrap;/);
    expect(css).not.toMatch(/overflow-x|nowrap|\b(left|right)\b/);
  });

  it("still has the one send button, which hands the text over", () => {
    const screen = mount(<AskAssistant owner="therapist-demo" />);
    // The chips are buttons too, but only the send button has an accessible name of its own.
    expect(screen.nodes().filter((n) => n.type === "button" && n.props["aria-label"]).map((n) => n.props["aria-label"])).toEqual([SEND]);
  });

  it("has an icon-only round send button with a name and a title, the same one as the chat", () => {
    const screen = mount(<AskAssistant owner="therapist-demo" />);
    const button = screen.nodes().find((n) => n.type === "button")!;
    expect([textOf(button), button.props["aria-label"], button.props.title]).toEqual(["", "שליחה", "שליחה"]);
    // The send button now lives in the shared Composer, which the home box and the chat both use.
    expect(readFileSync(new URL("./AskAssistant.tsx", import.meta.url), "utf8")).toContain("<Composer");
    expect(readFileSync(new URL("../../components/Composer.tsx", import.meta.url), "utf8")).toContain("<SendButton");
  });
});

describe("dictation and layout of the home box", () => {
  const MIC = "הכתבה בקול";
  const CANCEL = "ביטול ההכתבה";
  const FINISH = "סיום ההכתבה";
  const hasClass = (node: ReturnType<Screen["nodes"]>[number], name: string) => String(node.props.className ?? "").includes(name);
  const supported = () => {
    vi.stubGlobal("webkitSpeechRecognition", FakeRecognition);
    FakeRecognition.instances = [];
    const screen = mount(<AskAssistant owner="therapist-demo" />);
    screen.nodes(); // the first render queues the effect
    flushEffects();
    return screen;
  };
  const box = (screen: Screen) => screen.nodes().find((n) => hasClass(n, "box"))!;

  it("test_home_composer_is_one_box_field_then_actions_then_divider_then_chips", () => {
    const screen = mount(<AskAssistant owner="therapist-demo" />);
    const parts = box(screen).children.filter((c) => typeof c !== "string");
    expect(parts.map((part) => (part as { type: string }).type)).toEqual(["textarea", "div", "div"]);
    const [field, actions, footer] = parts as ReturnType<Screen["nodes"]>;
    expect(hasClass(actions, "actions")).toBe(true);
    expect(hasClass(footer, "footer")).toBe(true);
    // The chips are inside that same box, below the field.
    expect(footer.children.some((c) => typeof c !== "string" && c.props.role === "group" && c.props["aria-label"] === "שאלות מוכנות")).toBe(true);
    expect(field.props.rows).toBe(1);
    const css = readFileSync(new URL("../../components/Composer.module.css", import.meta.url), "utf8");
    expect(css).toMatch(/\.footer \{[^}]*border-block-start: 1px solid var\(--rule\)/);
    expect(css).toMatch(/\.area \{[^}]*inline-size: 100%[^}]*padding-inline: var\(--s2\)/);
    expect(css).toMatch(/\.actions \{[^}]*justify-content: flex-start/);
    expect(css).not.toMatch(/\b(left|right)\b/);
  });

  it("shows no microphone when the browser has no speech recognition", () => {
    const screen = mount(<AskAssistant owner="therapist-demo" />);
    screen.nodes();
    flushEffects();
    expect(screen.find(MIC)).toBeUndefined();
  });

  it("test_home_send_sits_before_the_mic_in_the_actions_row", () => {
    const screen = supported();
    const mic = screen.find(MIC)!;
    expect([mic.props["aria-label"], mic.props.title]).toEqual([MIC, MIC]);
    const actions = screen.nodes().find((n) => hasClass(n, "actions"))!;
    expect(actions.children.map((c) => (typeof c === "string" ? c : c.props["aria-label"]))).toEqual([SEND, MIC]);
    const css = readFileSync(new URL("../../components/Composer.module.css", import.meta.url), "utf8");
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
    const css = readFileSync(new URL("../../components/Composer.module.css", import.meta.url), "utf8");
    expect(css).toMatch(/\.wave \{[^}]*color: var\(--harbor\)/); // the canvas paints in its own text colour
    expect(css).not.toMatch(/--clay|\bred\b/);
    // Reduced motion is handled where the animation is: see voice-wave.test.ts (no frame loop, no microphone).
    expect(readFileSync(new URL("../../lib/voice-wave.ts", import.meta.url), "utf8")).toContain("prefers-reduced-motion: reduce");
  });

  // Named: a canvas's pixel size (css size times the pixel ratio) must never feed back into the layout.
  it("test_wave_canvas_cannot_change_the_layout", () => {
    const css = readFileSync(new URL("../../components/Composer.module.css", import.meta.url), "utf8");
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
    const source = readFileSync(new URL("../../components/VoiceWave.tsx", import.meta.url), "utf8");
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
    expect(push).not.toHaveBeenCalled();
    expect(store.size).toBe(0);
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
    expect(push).not.toHaveBeenCalled();
  });

  it("test_home_dictated_question_gets_a_question_mark_and_typed_text_does_not", () => {
    const screen = supported();
    type(screen, "מה קרה");
    expect(area(screen).props.value).toBe("מה קרה");
    type(screen, "");
    screen.click(MIC);
    FakeRecognition.last().say("מתי הפגישה הבאה");
    screen.click(FINISH);
    expect(area(screen).props.value).toBe("מתי הפגישה הבאה?");
    expect(push).not.toHaveBeenCalled(); // dictation never sends
  });

  it("test_chip_tap_stops_dictation_and_hands_off_only_the_question", () => {
    const screen = supported();
    screen.click(MIC);
    FakeRecognition.last().say("לא לשלוח");
    screen.click(QUESTION);
    expect(FakeRecognition.last().aborted).toBe(1);
    expect(JSON.parse(store.get(KEY)!)).toEqual({ owner: "therapist-demo", text: QUESTION });
    expect(push).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["not-allowed", "אין הרשאה למיקרופון. אפשר לאשר אותה בהגדרות הדפדפן."],
    ["no-speech", "לא שמענו דבר. נסו שוב."],
    ["network", "ההכתבה לא זמינה כרגע."],
  ])("test_home_dictation_error_%s_is_a_fixed_alert", (code, message) => {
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

const QUESTION = READY_QUESTIONS[0];
