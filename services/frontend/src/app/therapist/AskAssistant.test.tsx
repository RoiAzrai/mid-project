// The home page box. The real component runs with a fake router and fake sessionStorage.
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
const SEND = "שליחה לעוזר";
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
  it("has a label for screen readers and the hint", () => {
    const screen = mount(<AskAssistant />);
    const label = screen.nodes().find((n) => n.type === "label")!;
    expect(textOf(label)).toBe("שאל את העוזר האישי");
    expect(label.props.htmlFor).toBe(area(screen).props.id);
    expect(area(screen).props["aria-describedby"]).toBe("ask-assistant-hint");
    expect(textOf(screen.nodes().find((n) => n.props.id === "ask-assistant-hint")!)).toBe("Enter לשליחה, Shift+Enter לשורה חדשה");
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

describe("the ready questions on the home page", () => {
  const QUESTIONS = ["מה היום שלי?", "מי המטופל הבא?", "אילו סיכומים מהשבוע מחכים לאישור?", "מה הנוהל לביטול פגישה?"];

  it("shows the four questions as buttons in a named group, in order", () => {
    const screen = mount(<AskAssistant />);
    const group = screen.nodes().find((n) => n.props.role === "group")!;
    expect(group.props["aria-label"]).toBe("שאלות מוכנות");
    expect(group.children.map(textOf)).toEqual(QUESTIONS);
  });

  it.each(QUESTIONS)("hands %s to a new assistant chat, which can take it only once", async (question) => {
    const { takeHandoff } = await import("../../lib/assistant-handoff");
    mount(<AskAssistant />).click(question);
    expect(push.mock.calls).toEqual([["/therapist/assistant"]]); // the question is not in the URL
    expect(takeHandoff()).toBe(question);
    expect(takeHandoff()).toBeNull(); // a refresh or the back button finds nothing to send
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("sends the question, not what was typed in the box", () => {
    const screen = mount(<AskAssistant />);
    type(screen, "טיוטה");
    screen.click(QUESTIONS[0]);
    expect(store.get(KEY)).toBe(QUESTIONS[0]);
  });

  it("stays on the page with a fixed message when the question cannot be kept", () => {
    vi.stubGlobal("sessionStorage", {
      setItem: () => {
        throw new Error("blocked");
      },
    });
    const screen = mount(<AskAssistant />);
    screen.click(QUESTIONS[0]);
    expect(push).not.toHaveBeenCalled();
    expect(screen.nodes().filter((n) => n.props.role === "alert").map(textOf).join("")).toBe(HANDOFF_FAILED);
  });
});
