// The home page box. The real component runs with a fake router and fake sessionStorage.
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { mount, textOf } from "../../test/mini-react";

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
    const screen = mount(<AskAssistant />);
    const label = screen.nodes().find((n) => n.type === "label")!;
    expect(textOf(label)).toBe("Togepy, העוזר האישי");
    expect(label.props.htmlFor).toBe(area(screen).props.id);
    expect(area(screen).props["aria-describedby"]).toBeUndefined();
  });

  it("hands the message over and goes to the assistant, with the button", () => {
    const screen = mount(<AskAssistant />);
    type(screen, "  שאלה על נועה  ");
    screen.click(SEND);
    expect(store.get(KEY)).toBe("שאלה על נועה");
    expect(push).toHaveBeenCalledWith("/therapist/assistant");
  });

  it("does the same on Enter", () => {
    const screen = mount(<AskAssistant />);
    type(screen, "שאלה");
    expect(press(screen).preventDefault).toHaveBeenCalled();
    expect(store.get(KEY)).toBe("שאלה");
    expect(push).toHaveBeenCalledTimes(1);
  });

  it("never puts the message in the URL", () => {
    const screen = mount(<AskAssistant />);
    type(screen, "נועה דמו, שינה");
    screen.click(SEND);
    expect(push.mock.calls).toEqual([["/therapist/assistant"]]);
  });

  it("keeps Shift+Enter as a new line and ignores IME composition", () => {
    const screen = mount(<AskAssistant />);
    type(screen, "שאלה");
    expect(press(screen, { shiftKey: true }).preventDefault).not.toHaveBeenCalled();
    expect(press(screen, { nativeEvent: { isComposing: true } }).preventDefault).not.toHaveBeenCalled();
    expect(press(screen, { keyCode: 229 }).preventDefault).not.toHaveBeenCalled();
    expect(push).not.toHaveBeenCalled();
    expect(store.size).toBe(0);
  });

  it.each(["", "  \n "])("does nothing for an empty message (%j)", (text) => {
    const screen = mount(<AskAssistant />);
    type(screen, text);
    screen.click(SEND);
    press(screen);
    expect(push).not.toHaveBeenCalled();
    expect(store.size).toBe(0);
  });

  it("makes no request of its own", () => {
    const screen = mount(<AskAssistant />);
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
    const screen = mount(<AskAssistant />);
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
    const screen = mount(<AskAssistant />);
    expect(group(screen)!.children.map(textOf)).toEqual(QUESTIONS);
    expect(screen.text()).not.toContain("לשליחה");
    expect(screen.nodes().some((n) => n.type === "code")).toBe(false);
    expect(area(screen)).toBeDefined();
    const source = readFileSync(new URL("./AskAssistant.tsx", import.meta.url), "utf8");
    expect(source).not.toMatch(/SendHint/);
    expect(source).toContain("questions={READY_QUESTIONS}");
  });

  it.each(QUESTIONS)("test_home_chip_hands_off_its_question_once: %s", (question) => {
    const screen = mount(<AskAssistant />);
    screen.click(question);
    expect(store.get(KEY)).toBe(question);
    expect(push).toHaveBeenCalledTimes(1);
    expect(push).toHaveBeenCalledWith("/therapist/assistant");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("test_home_chip_shows_the_fixed_error_when_the_handoff_fails", () => {
    vi.stubGlobal("sessionStorage", { getItem: () => null, removeItem: () => {}, setItem: () => { throw new Error("full"); } });
    const screen = mount(<AskAssistant />);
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
    const screen = mount(<AskAssistant />);
    // The chips are buttons too, but only the send button has an accessible name of its own.
    expect(screen.nodes().filter((n) => n.type === "button" && n.props["aria-label"]).map((n) => n.props["aria-label"])).toEqual([SEND]);
  });

  it("has an icon-only round send button with a name and a title, the same one as the chat", () => {
    const screen = mount(<AskAssistant />);
    const button = screen.nodes().find((n) => n.type === "button")!;
    expect([textOf(button), button.props["aria-label"], button.props.title]).toEqual(["", "שליחה", "שליחה"]);
    expect(readFileSync(new URL("./AskAssistant.tsx", import.meta.url), "utf8")).toContain("<SendButton");
  });
});
