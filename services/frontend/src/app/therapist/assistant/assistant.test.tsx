// The therapist assistant. The real page, chat and action run; only fetch is fake.
import { existsSync, readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { startsGroup } from "../../../lib/assistant";
import { READY_QUESTIONS } from "../../../lib/ready-questions";
import { takeBriefRequest } from "../../../lib/reminder";
import { signToken } from "../../../lib/tokens";
import { jsonResponse, Redirect, TEST_ENV, TEST_TOKEN_SETTINGS } from "../../../test/env";
import { FakeRecognition } from "../../../test/fake-recognition";
import { flushEffects, mount, settle, textOf } from "../../../test/mini-react";

const therapist = signToken({ role: "therapist", therapistId: "therapist-demo", displayName: "דנה דמו" }, TEST_TOKEN_SETTINGS);
const patient = signToken(
  { role: "patient", patientId: "patient-1", therapistId: "therapist-demo", displayName: "נועה דמו" },
  TEST_TOKEN_SETTINGS,
);
let token = therapist;
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  ...(await import("../../../test/mini-react")).hooks,
}));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => ({ name: "tb_session", value: token }) }) }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn() }),
  redirect: (url: string) => {
    throw new Redirect(url);
  },
  // Next's own: throws its redirect errors on, and returns for any other error.
  unstable_rethrow: (error: unknown) => {
    if (error instanceof Redirect) throw error;
  },
}));

const { AssistantChat } = await import("./AssistantChat");
const { sendMessageAction } = await import("./actions");
const { default: Page } = await import("./page");

const AI = "http://ai.test:8003/assistant/messages";
const NOTE_ID = "20261201T090000000000Z-0123456789abcdef";
const LABEL = "הצעה מתוך נוהלי המרפאה, לא אבחנה ולא המלצה טיפולית";
const SEND = "שליחת ההודעה";
const SAVE = "שמור כסיכום";
const SAVED = "הסיכום נשמר בדף המטופל/ת, מסומן \"נוצר בעזרת Togepy\". הוא פרטי עד שתשתפו אותו.";
const FAILED =
  'לא התקבלה תשובה מהעוזר. נסו לשלוח שוב. אם ביקשתם תקציר, ייתכן שהוא כבר נשמר: בדף המטופל/ת לחצו על "הצג תקציר אחרון" ובדקו את התאריך.';

const BRIEF = {
  status: "ok" as const,
  generated_at: "2026-12-08T07:30:00Z",
  prompt_version: "brief-v1",
  record_sentences: [{ text: "SENTENCE-ONE", sources: [{ note_id: NOTE_ID, note_date: "2026-12-01" }] }],
  suggestions: [{ text: "SUGGESTION-ONE", sources: [{ doc_id: "DOC-ID", title: "הכנה לפגישה", section: "לפני הפגישה", version: "1.2" }] }],
};
const SOURCE = { doc_id: "DOC-ID", title: "ביטולים", section: "ביטול מאוחר", version: "2.0" };
const reply = (over: object = {}) => ({ reply: "REPLY-ONE", patient_id: null, brief: null, handbook_sources: [], ...over });

const open = (maxMessages = 12) => mount(<AssistantChat maxMessages={maxMessages} />);
type Screen = ReturnType<typeof mount>;
const input = (screen: Screen) => screen.nodes().find((n) => n.type === "textarea")!;
const type = (screen: Screen, value: string) => (input(screen).props.onChange as (e: object) => void)({ target: { value } });
const alertText = (screen: Screen) => screen.nodes().filter((n) => n.props.role === "alert").map(textOf).join("");
const statusText = (screen: Screen) => screen.nodes().filter((n) => n.props.role === "status").map(textOf).join("");
const messages = (screen: Screen) => screen.nodes().filter((n) => n.props["data-role"]);
const done = (screen: Screen) => vi.waitFor(() => expect(screen.find(SEND)!.props["aria-busy"]).toBe(false));
const send = async (screen: Screen, text: string) => {
  type(screen, text);
  screen.click(SEND);
  await done(screen);
};

let fetchMock: ReturnType<typeof vi.fn>;
const answer = (body: unknown, status = 200) => fetchMock.mockImplementation(async () => jsonResponse(body, status));
const body = (call = fetchMock.mock.calls.length - 1) =>
  JSON.parse(fetchMock.mock.calls[call][1].body) as { messages: { role: string; content: string }[]; session_id?: string };
// The messages only: the conversation id has its own tests below.
const sent = (call = fetchMock.mock.calls.length - 1) => ({ messages: body(call).messages });

beforeEach(() => {
  token = therapist;
  for (const [key, value] of Object.entries(TEST_ENV)) vi.stubEnv(key, value);
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("who can use the assistant", () => {
  it("shows the chat to a therapist", async () => {
    const html = renderToStaticMarkup(await Page());
    expect(html).toContain("<h1>Togepy</h1>");
    expect(html).toContain("<textarea");
    expect(html).not.toContain("ai.test");
    expect(html).not.toContain(therapist);
  });

  // Named: a patient cannot open /therapist/assistant.
  it("test_patient_cannot_open_the_assistant", async () => {
    token = patient;
    await expect(Page()).rejects.toMatchObject({ url: "/login" });
  });

  it("test_assistant_action_rejects_patient_token", async () => {
    token = patient;
    await expect(sendMessageAction([{ role: "user", content: "שאלה" }])).rejects.toMatchObject({ url: "/login" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("401 sends the user to /login", async () => {
    answer({}, 401);
    await expect(sendMessageAction([{ role: "user", content: "שאלה" }])).rejects.toMatchObject({ url: "/login?error=expired" });
  });

  // Named: AI_URL and the token stay on the server, and nothing is kept in the browser.
  it("keeps the settings on the server and the conversation out of browser storage", async () => {
    answer(reply());
    const result = JSON.stringify(await sendMessageAction([{ role: "user", content: "שאלה" }]));
    expect(result).not.toContain("ai.test");
    expect(result).not.toContain(therapist);
    for (const name of ["./AssistantChat.tsx", "../../../lib/assistant.ts"]) {
      const source = readFileSync(new URL(name, import.meta.url), "utf8");
      expect(source).not.toMatch(/lib\/config|from "\.\/config"|process\.env|AI_URL|callService|api\/ai/);
      expect(source).not.toMatch(/localStorage|sessionStorage|indexedDB|document\.cookie|dangerouslySetInnerHTML/);
    }
  });
});

describe("sending a message", () => {
  it("posts the message with the therapist's token and shows the reply", async () => {
    answer(reply());
    const screen = open();
    await send(screen, "  מה יש לי היום?  ");
    expect(fetchMock.mock.calls.map(([url, init]) => [init.method, url])).toEqual([["POST", AI]]);
    expect(fetchMock.mock.calls[0][1].headers.Authorization).toBe(`Bearer ${therapist}`);
    expect(sent()).toEqual({ messages: [{ role: "user", content: "מה יש לי היום?" }] });
    expect(messages(screen).map((m) => m.props["data-role"])).toEqual(["user", "assistant"]);
    expect(textOf(messages(screen)[1])).toContain("REPLY-ONE");
    expect(input(screen).props.value).toBe("");
  });

  // Named: a reply is signed Togepy and carries no "made by AI" label (owner decision 11-12-2026).
  it("signs the reply Togepy and shows no AI label", async () => {
    answer(reply());
    const screen = open();
    await send(screen, "שאלה");
    const [mine, theirs] = messages(screen).map(textOf);
    expect(theirs).toContain("Togepy");
    expect(theirs).not.toContain("בינה מלאכותית");
    expect(mine).not.toContain("בינה מלאכותית");
  });

  it("limits the input to 2000 characters", () => {
    expect(input(open()).props.maxLength).toBe(2000);
  });

  it("sends nothing for an empty message", () => {
    const screen = open();
    type(screen, "   ");
    screen.click(SEND);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(messages(screen)).toEqual([]);
  });

  it("shows a waiting state and sends one request for a double click", async () => {
    let respond!: (response: Response) => void;
    fetchMock.mockImplementation(() => new Promise<Response>((resolve) => (respond = resolve)));
    const screen = open();
    type(screen, "שאלה");
    const onClick = screen.find(SEND)!.props.onClick as () => void;
    onClick();
    onClick(); // a second click before the screen renders again
    expect(screen.find(SEND)!.props.disabled).toBe(true);
    expect(screen.find(SEND)!.props["aria-busy"]).toBe(true);
    expect(input(screen).props.readOnly).toBe(true);
    expect(statusText(screen)).toContain("העוזר חושב");
    expect(statusText(screen)).toContain("זה יכול להימשך עד שתי דקות.");
    expect(textOf(messages(screen)[0])).toContain("שאלה");
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
    respond(jsonResponse(reply()));
    await done(screen);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(screen.find(SEND)!.props.disabled).toBe(false);
    expect(input(screen).props.readOnly).toBe(false);
    expect(statusText(screen)).toBe("");
  });

  it("shows an accessible thinking indicator that stops at the reply", async () => {
    let respond!: (response: Response) => void;
    fetchMock.mockImplementation(() => new Promise<Response>((resolve) => (respond = resolve)));
    const screen = open();
    type(screen, "שאלה");
    screen.click(SEND);
    const status = screen.nodes().filter((n) => n.props.role === "status");
    expect(status).toHaveLength(1);
    expect(status[0].props["aria-label"]).toBe("העוזר חושב. זה יכול להימשך עד שתי דקות.");
    // The spinners are decoration only: the one in the thinking line and the one in the send button (the icons are svg, also hidden).
    expect(screen.nodes().filter((n) => n.type !== "svg" && n.props["aria-hidden"] === "true")).toHaveLength(2);
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
    respond(jsonResponse(reply()));
    await done(screen);
    expect(screen.nodes().some((n) => n.props.role === "status")).toBe(false);
  });

  it("stops the animation for prefers-reduced-motion and keeps the logical, RTL-safe styles", () => {
    // The turning is the shared spinner's: with reduced motion its bars stand still (the dots are gone).
    const spinner = readFileSync(new URL("../../../components/Spinner.module.css", import.meta.url), "utf8");
    expect(spinner).toMatch(/@media \(prefers-reduced-motion: reduce\)[^}]*\{[^}]*animation: none/);
    const css = readFileSync(new URL("../../../components/Thinking.module.css", import.meta.url), "utf8");
    expect(css).not.toMatch(/\b(left|right)\b/);
  });

  // Named: the reply is plain text, never HTML.
  it("shows markup in a reply as text", async () => {
    answer(reply({ reply: '<img src="x" onerror="alert(1)">' }));
    const screen = open();
    await send(screen, "שאלה");
    expect(textOf(messages(screen)[1])).toContain('<img src="x" onerror="alert(1)">');
    expect(screen.nodes().some((n) => n.type === "img" || "dangerouslySetInnerHTML" in n.props)).toBe(false);
  });
});

describe("the ready questions as chips", () => {
  const group = (screen: Screen) => screen.nodes().find((n) => n.props.role === "group" && n.props["aria-label"] === "שאלות מוכנות");
  const chips = (screen: Screen) => READY_QUESTIONS.map((question) => screen.find(question)!);

  it("are chips in wrapping rows of real buttons, never shorter than 44px", () => {
    const css = readFileSync(new URL("../../../components/ReadyQuestions.module.css", import.meta.url), "utf8");
    expect(css).toMatch(/\.list \{[^}]*display: flex;[^}]*flex-wrap: wrap;[^}]*gap: var\(--s2\)/);
    expect(css).not.toMatch(/overflow-x|nowrap/); // test_chips_wrap_and_never_scroll_sideways
    expect(css).toMatch(/\.chip \{[^}]*max-inline-size: 100%/);
    expect(css).toMatch(/\.chip \{[^}]*border-radius: var\(--radius-pill\)/);
    expect(css).not.toMatch(/min-block-size|block-size: [0-9.]+(px|rem)/); // the Button's own var(--tap) is the floor
    expect(css).not.toMatch(/\b(left|right)\b/);
  });

  // Named: the chips stay in one row above the composer, also once the conversation has started.
  it("test_chips_stay_in_one_row_above_the_composer", async () => {
    answer(reply());
    const screen = open();
    expect(screen.nodes().filter((n) => n.props.role === "group" && n.props["aria-label"] === "שאלות מוכנות")).toHaveLength(1);
    expect(group(screen)!.children.map(textOf)).toEqual(READY_QUESTIONS);
    const types = screen.nodes();
    // Next to the composer: after the log, before the input, and never inside the log.
    expect(types.findIndex((n) => n.props.role === "group")).toBeGreaterThan(types.findIndex((n) => n.props.role === "log"));
    expect(types.findIndex((n) => n.props.role === "group")).toBeLessThan(types.findIndex((n) => n.type === "textarea"));
    expect(screen.nodes().find((n) => n.props.role === "log")!.children.map(textOf).join("")).not.toContain(READY_QUESTIONS[0]);
    await send(screen, "שאלה");
    expect(group(screen)!.children.map(textOf)).toEqual(READY_QUESTIONS);
  });

  // Named: like the composer, the chips are off while the assistant is thinking.
  it("test_chips_are_disabled_while_thinking", async () => {
    let respond!: (response: Response) => void;
    fetchMock.mockImplementation(() => new Promise<Response>((resolve) => (respond = resolve)));
    const screen = open();
    expect(chips(screen).every((chip) => !chip.props.disabled)).toBe(true);
    screen.click(READY_QUESTIONS[0]);
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(chips(screen).every((chip) => chip.props.disabled)).toBe(true);
    respond(jsonResponse(reply()));
    await done(screen);
    expect(chips(screen).every((chip) => !chip.props.disabled)).toBe(true);
  });

  // Named: tapping a chip sends the question at once.
  it.each(READY_QUESTIONS)("test_tapping_chip_sends_it_at_once: %s", async (question) => {
    answer(reply());
    const screen = open();
    screen.click(question);
    await done(screen);
    expect(sent().messages).toEqual([{ role: "user", content: question }]);
    expect(messages(screen)).toHaveLength(2);
  });

  it("sends one request for a double tap", async () => {
    let respond!: (response: Response) => void;
    fetchMock.mockImplementation(() => new Promise<Response>((resolve) => (respond = resolve)));
    const screen = open();
    const onClick = screen.find(READY_QUESTIONS[0])!.props.onClick as () => void;
    onClick();
    onClick(); // a second tap before the screen renders again
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
    respond(jsonResponse(reply()));
    await done(screen);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("keeps what was typed in the input", async () => {
    answer(reply());
    const screen = open();
    type(screen, "טיוטה");
    screen.click(READY_QUESTIONS[0]);
    await done(screen);
    expect(sent().messages.map((m) => m.content)).toEqual([READY_QUESTIONS[0]]);
    expect(input(screen).props.value).toBe("טיוטה");
  });

  it.each([
    ["an empty input gets the question back", "", READY_QUESTIONS[0]],
    ["a typed draft is not replaced", "טיוטה", "טיוטה"],
  ])("after a failure, %s, and the chips are back", async (_, draft, left) => {
    answer({}, 502);
    const screen = open();
    type(screen, draft);
    screen.click(READY_QUESTIONS[0]);
    await done(screen);
    expect(alertText(screen)).toBe(FAILED);
    expect(input(screen).props.value).toBe(left);
    expect(chips(screen).every(Boolean)).toBe(true);
  });
});

describe("Enter sends the message", () => {
  const key = (screen: Screen, over: object = {}) => {
    const event = { key: "Enter", shiftKey: false, nativeEvent: {}, preventDefault: vi.fn(), ...over };
    (input(screen).props.onKeyDown as (e: object) => void)(event);
    return event;
  };

  it("sends on Enter and does not insert a new line", async () => {
    answer(reply());
    const screen = open();
    type(screen, "שאלה");
    const event = key(screen);
    expect(event.preventDefault).toHaveBeenCalled();
    await done(screen);
    expect(sent()).toEqual({ messages: [{ role: "user", content: "שאלה" }] });
  });

  it("leaves Shift+Enter as a new line", () => {
    const screen = open();
    type(screen, "שאלה");
    const event = key(screen, { shiftKey: true });
    expect(event.preventDefault).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    ["an empty box", ""],
    ["spaces only", " \n  "],
  ])("sends nothing on Enter for %s", (_, text) => {
    const screen = open();
    type(screen, text);
    key(screen);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(messages(screen)).toEqual([]);
  });

  it.each([
    ["isComposing on the event", { isComposing: true }],
    ["isComposing on the native event", { nativeEvent: { isComposing: true } }],
    ["keyCode 229", { keyCode: 229 }],
  ])("does not send while an IME is composing (%s)", (_, over) => {
    const screen = open();
    type(screen, "שאלה");
    expect(key(screen, over).preventDefault).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("does not send a second message while a reply is pending", async () => {
    let respond!: (response: Response) => void;
    fetchMock.mockImplementation(() => new Promise<Response>((resolve) => (respond = resolve)));
    const screen = open();
    type(screen, "ראשונה");
    key(screen);
    type(screen, "שנייה");
    key(screen);
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
    respond(jsonResponse(reply()));
    await done(screen);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("keeps the send button, and keeps Enter as the way to send without saying so on the screen", () => {
    const screen = open();
    expect(screen.find(SEND)).toBeDefined();
    expect(typeof input(screen).props.onKeyDown).toBe("function");
  });
});

describe("a first message handed over from the home page", () => {
  const KEY = "tb_assistant_first_message";
  let store: Map<string, string>;
  beforeEach(() => {
    store = new Map();
    vi.stubGlobal("sessionStorage", {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
    });
  });
  /** Render, then run the mount effects as the browser does. */
  const arrive = (screen: Screen) => {
    screen.text();
    flushEffects();
  };

  it("sends it once as the first message, shows the thinking indicator and clears it", async () => {
    answer(reply());
    store.set(KEY, "  מה יש לי היום?  ");
    const screen = open();
    arrive(screen);
    expect(store.has(KEY)).toBe(false);
    expect(statusText(screen)).toContain("העוזר חושב");
    await done(screen);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(sent()).toEqual({ messages: [{ role: "user", content: "מה יש לי היום?" }] });
    expect(messages(screen).map((m) => m.props["data-role"])).toEqual(["user", "assistant"]);
    // The conversation goes on from there.
    await send(screen, "ועוד שאלה");
    expect(sent().messages.map((m) => m.content)).toEqual(["מה יש לי היום?", "REPLY-ONE", "ועוד שאלה"]);
  });

  it("sends nothing when there is no handed-off message", () => {
    arrive(open());
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("sends nothing for a blank handed-off message, and clears it", () => {
    store.set(KEY, "   ");
    arrive(open());
    expect(fetchMock).not.toHaveBeenCalled();
    expect(store.has(KEY)).toBe(false);
  });

  // A reload and the back button mount the screen again: nothing is left to send.
  it("does not send it again for a reload or the back button", async () => {
    answer(reply());
    store.set(KEY, "שאלה");
    const first = open();
    arrive(first);
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    await done(first);
    const reloaded = open();
    arrive(reloaded);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(messages(reloaded)).toEqual([]);
  });

  // React strict mode runs the effect twice on one screen: the second run must find nothing.
  it("is taken once: a second read, as in strict mode, gets nothing", async () => {
    const { takeHandoff } = await import("../../../lib/assistant-handoff");
    store.set(KEY, "שאלה");
    expect(takeHandoff()).toBe("שאלה");
    expect(takeHandoff()).toBeNull();
  });

  it("keeps the message out of the URL and out of the page source", () => {
    for (const name of ["./AssistantChat.tsx", "./page.tsx", "../AskAssistant.tsx"]) {
      const source = readFileSync(new URL(name, import.meta.url), "utf8");
      expect(source).not.toMatch(/searchParams|useSearchParams|\?q=|localStorage|document\.cookie/);
    }
  });
});

describe("the history sent to the server", () => {
  it("holds the earlier turns, each trimmed to 2000 characters", async () => {
    answer(reply({ reply: "א".repeat(2500) }));
    const screen = open();
    await send(screen, "ראשונה");
    expect(textOf(messages(screen)[1])).toContain("א".repeat(2500)); // the screen shows all of it
    await send(screen, "שנייה");
    expect(sent().messages).toEqual([
      { role: "user", content: "ראשונה" },
      { role: "assistant", content: "א".repeat(2000) },
      { role: "user", content: "שנייה" },
    ]);
  });

  // Half of a surrogate pair is not valid JSON text: ai-service would answer 422.
  it("does not cut a character in two", async () => {
    answer(reply());
    await sendMessageAction([{ role: "user", content: `${"a".repeat(1999)}😀b` }]);
    expect(sent().messages[0].content).toBe(`${"a".repeat(1999)}😀`);
  });

  it.each([
    [undefined, 12],
    ["4", 4],
  ])("sends only the last messages (ASSISTANT_MAX_MESSAGES=%s)", async (setting, limit) => {
    vi.stubEnv("ASSISTANT_MAX_MESSAGES", setting);
    answer(reply());
    const history = Array.from({ length: 15 }, (_, i) => ({ role: i % 2 ? ("assistant" as const) : ("user" as const), content: `m${i}` }));
    await sendMessageAction(history);
    expect(sent().messages).toEqual(history.slice(-limit));
  });

  it("is limited in the browser too, so a long talk stays small", async () => {
    answer(reply());
    const screen = open(3);
    await send(screen, "ראשונה");
    await send(screen, "שנייה");
    expect(sent().messages.map((m) => m.content)).toEqual(["ראשונה", "REPLY-ONE", "שנייה"]);
    await send(screen, "שלישית");
    expect(sent().messages.map((m) => m.content)).toEqual(["שנייה", "REPLY-ONE", "שלישית"]);
  });

  it("sends the role and the content only, never a brief", async () => {
    answer(reply({ patient_id: "patient-1", brief: BRIEF }));
    const screen = open();
    await send(screen, "תקציר");
    await send(screen, "ועוד");
    expect(Object.keys(sent().messages[1])).toEqual(["role", "content"]);
    expect(JSON.stringify(sent())).not.toContain("SENTENCE-ONE");
  });
});

describe("a brief and handbook sources in a reply", () => {
  it("shows the brief with its sources and the labelled suggestion", async () => {
    answer(reply({ patient_id: "patient-1", brief: BRIEF }));
    const screen = open();
    await send(screen, "תקציר לנועה");
    // The brief is the shared BriefText component, so it is expanded here with the chat.
    expect(screen.text()).toContain("SENTENCE-ONE");
    expect(screen.text()).toContain("רשומה מ-1 בדצמבר 2026");
    expect(screen.text()).toContain("נוצר ב-8 בדצמבר 2026, 09:30");
    const box = screen.nodes().find((n) => n.type === "aside")!;
    expect(textOf(box)).toContain(LABEL);
    expect(textOf(box)).toContain("הכנה לפגישה · לפני הפגישה");
    expect(screen.text()).not.toContain("DOC-ID");
  });

  // A new tab: leaving the page would lose the conversation, which is not stored.
  it("links each record source to the note on the patient's page, in a new tab", async () => {
    answer(reply({ patient_id: "patient-1", brief: BRIEF }));
    const screen = open();
    await send(screen, "תקציר לנועה");
    const links = screen.nodes().filter((n) => n.type === "a" && String(n.props.href).includes("#note-"));
    // The number after the sentence, then the same source in the list under the brief.
    const link = [`/therapist/patients/patient-1#note-${NOTE_ID}`, "_blank", "noopener"];
    expect(links.map((a) => [a.props.href, a.props.target, a.props.rel])).toEqual([link, link]);
  });

  it.each([
    ["a brief", BRIEF, true],
    ["a brief with nothing in it", { ...BRIEF, status: "not_enough_information", record_sentences: [], suggestions: [] }, false],
  ])("offers under %s a link to the patient page, and saving only when it has sentences", async (_, brief, savable) => {
    answer(reply({ patient_id: "patient-1", brief }));
    const screen = open();
    await send(screen, "תקציר לנועה");
    const links = screen.nodes().filter((n) => n.type === "a" && !String(n.props.href).includes("#note-"));
    expect(links.map((a) => [textOf(a), a.props.href, a.props.target])).toEqual([["לדף המטופל/ת", "/therapist/patients/patient-1", "_blank"]]);
    expect(Boolean(screen.find(SAVE))).toBe(savable);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("shows the handbook sources under the suggestion label", async () => {
    answer(reply({ handbook_sources: [SOURCE] }));
    const screen = open();
    await send(screen, "מה הנוהל?");
    const box = screen.nodes().find((n) => n.type === "aside")!;
    expect(textOf(box)).toContain(LABEL);
    expect(textOf(box)).toContain("ביטולים · ביטול מאוחר");
    expect(screen.text()).not.toContain("DOC-ID");
  });

  it("has no brief and no box for a plain reply", async () => {
    answer(reply());
    const screen = open();
    await send(screen, "שלום");
    expect(screen.nodes().some((n) => n.type === "aside")).toBe(false);
    expect(screen.text()).not.toContain("נוצר ב-");
  });
});

describe("next actions for the patients a reply is about", () => {
  const NOA = { patient_id: "patient-1", display_name: "נועה דמו" };
  const ITAI = { patient_id: "patient-2", display_name: "איתי דמו" };
  const anchors = (screen: Screen) => screen.nodes().filter((n) => n.type === "a" && !String(n.props.href).includes("#note-"));
  // The buttons are icons: they are found by their accessible name.
  const nameOf = (a: ReturnType<Screen["nodes"]>[number]) => String(a.props["aria-label"] ?? textOf(a));
  const shown = (screen: Screen) => anchors(screen).map((a) => [nameOf(a), a.props.href, a.props.target, a.props.rel]);
  const actions = (id: string, name: string) => [
    [`לדף של ${name}`, `/therapist/patients/${id}`, "_blank", "noopener"],
    [`הכנת תקציר ל${name}`, `/therapist/patients/${id}`, "_blank", "noopener"],
  ];
  const click = (node: ReturnType<Screen["nodes"]>[number]) => (node.props.onClick as (() => void) | undefined)?.();
  const ask = async (over: object) => {
    answer(reply(over));
    const screen = open();
    await send(screen, "מי הבא?");
    return screen;
  };

  beforeEach(() => {
    const stored = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => void stored.set(key, value),
      removeItem: (key: string) => void stored.delete(key),
    });
  });

  it("offers each patient's page and a brief, in a new tab, in the order given", async () => {
    const screen = await ask({ patients: [NOA, ITAI] });
    expect(shown(screen)).toEqual([...actions("patient-1", "נועה דמו"), ...actions("patient-2", "איתי דמו")]);
  });

  // Named: nothing is created until the therapist asks for it.
  it("shows five patients as five compact rows with two actions each", async () => {
    const five = [1, 2, 3, 4, 5].map((n) => ({ patient_id: `patient-${n}`, display_name: `מטופל${n} דמו` }));
    const screen = await ask({ patients: five });
    expect(shown(screen)).toEqual(five.flatMap((p) => actions(p.patient_id, p.display_name)));
    const rows = screen.nodes().filter((n) => hasClass(n, "patientRow"));
    expect(rows.length).toBe(5);
    // The name, then the two icon buttons under it: the buttons have no visible text.
    expect(rows.map((row) => textOf(row))).toEqual(five.map((p) => p.display_name));
    for (const row of rows) {
      const [name, buttons] = row.children as ReturnType<Screen["nodes"]>;
      expect(hasClass(name, "patientName")).toBe(true);
      expect(hasClass(buttons, "patientActions")).toBe(true);
      expect(buttons.children).toHaveLength(2);
    }
    for (const a of anchors(screen)) {
      expect(textOf(a)).toBe("");
      expect(a.props.title).toBe(a.props["aria-label"]); // the same words in the tooltip
      expect(within(a).some((n) => n.type === "svg" && n.props["aria-hidden"] === true)).toBe(true);
    }
    expect(anchors(screen).map((a) => a.props["aria-label"])).toContain("לדף של מטופל5 דמו");
  });

  it("styles the rows with logical properties only", () => {
    const css = assistantCss();
    const block = css.slice(css.indexOf(".patientRow"), css.indexOf("/* The summary form"));
    expect(block).toContain("flex-wrap: wrap");
    expect(block).not.toMatch(/\b(left|right)\b/);
  });

  it("asks the patient page for a brief only when the brief action is clicked", async () => {
    const screen = await ask({ patients: [NOA] });
    const [page, prepare] = anchors(screen);
    click(page);
    expect(takeBriefRequest("patient-1")).toBeNull();
    click(prepare);
    expect(takeBriefRequest("patient-1")).toBe("create");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("offers nothing for the patient whose brief is attached to the reply", async () => {
    const screen = await ask({ patient_id: "patient-1", brief: BRIEF, patients: [NOA, ITAI] });
    expect(shown(screen).map(([name]) => name)).toEqual(["לדף המטופל/ת", "לדף של איתי דמו", "הכנת תקציר לאיתי דמו"]);
    expect(shown(screen).length).toBe(3);
  });

  it.each([
    ["an empty list", { patients: [] }],
    ["no list", {}],
  ])("offers nothing for a reply with %s", async (_, over) => {
    const screen = await ask(over);
    expect(textOf(messages(screen)[1])).toContain("REPLY-ONE");
    expect(anchors(screen)).toEqual([]);
  });

  it("refuses a patient id that could change the link", async () => {
    answer(reply({ patients: [{ patient_id: "../login", display_name: "נועה דמו" }] }));
    expect(await sendMessageAction([{ role: "user", content: "שאלה" }])).toMatchObject({ ok: false });
  });
});

// The therapist saves the brief as a summary in the chat, with the summary form of the patient page.
// The assistant itself writes nothing: the form calls records-service with the therapist's token.
describe("saving a brief as a summary in the chat", () => {
  const NOTES = "http://records.test:8002/patients/patient-1/notes";
  const NOTE = {
    note_id: NOTE_ID,
    patient_id: "patient-1",
    type: "written",
    status: "approved",
    text: "x",
    homework: null,
    s3_key: null,
    published: false,
    created_at: "2026-12-10T09:00:00+00:00",
    updated_at: "2026-12-10T09:00:00+00:00",
    appointment_id: null,
    attempt: null,
    failed_stage: null,
    error_code: null,
    files_deleted_at: null,
    edited_at: null,
    from_brief: true,
  };
  type Screen = ReturnType<typeof open>;
  const area = (screen: Screen, at = 0) => screen.nodes().filter((n) => n.type === "textarea")[at];
  const form = (screen: Screen) => screen.nodes().find((n) => n.type === "form");
  const submit = async (screen: Screen) => {
    (form(screen)!.props.onSubmit as (e: object) => void)({ preventDefault() {} });
    await settle();
  };
  const opened = async () => {
    answer(reply({ patient_id: "patient-1", brief: BRIEF }));
    const screen = open();
    await send(screen, "תקציר לנועה");
    screen.click(SAVE);
    return screen;
  };
  const saveAnswers = (status = 201, body: object = NOTE) =>
    fetchMock.mockImplementation(async (url: string) => (url === NOTES ? jsonResponse(body, status) : jsonResponse(reply())));

  it("opens the summary form in the chat, filled with the brief's sentences only", async () => {
    const screen = await opened();
    // The chat's own box is the last textarea; the form's text is the first.
    expect(area(screen).props.value).toBe("SENTENCE-ONE");
    expect(screen.text()).not.toContain(SAVE); // the button gives way to the form
    expect(messages(screen)).toHaveLength(2);
    expect(fetchMock).toHaveBeenCalledTimes(1); // nothing is sent until the therapist saves
  });

  it("saves what the therapist edited, marked as from a brief, and keeps the chat", async () => {
    const screen = await opened();
    (area(screen).props.onChange as (e: object) => void)({ target: { value: "טקסט ערוך" } });
    saveAnswers();
    await submit(screen);
    const [url, init] = fetchMock.mock.calls.at(-1)!;
    expect([init.method, url]).toEqual(["POST", NOTES]);
    expect(init.headers.Authorization).toBe(`Bearer ${therapist}`);
    expect(JSON.parse(init.body)).toEqual({ text: "טקסט ערוך", homework: null, from_brief: true });
    expect(form(screen)).toBeUndefined();
    expect(statusText(screen)).toContain(SAVED);
    expect(messages(screen)).toHaveLength(2);
    expect(screen.text()).toContain("REPLY-ONE");
    expect(screen.find(SAVE)).toBeUndefined(); // saved once: no second copy by mistake
  });

  it("closes the form with ביטול and sends nothing", async () => {
    const screen = await opened();
    screen.click("ביטול");
    expect(form(screen)).toBeUndefined();
    expect(screen.find(SAVE)).toBeDefined();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("keeps the form and the edited text with a fixed message when saving fails", async () => {
    const screen = await opened();
    (area(screen).props.onChange as (e: object) => void)({ target: { value: "טקסט ערוך" } });
    saveAnswers(500, { detail: "RAW-BODY" });
    await submit(screen);
    expect(alertText(screen)).toBe("אירעה שגיאה. נסו שוב.");
    expect(area(screen).props.value).toBe("טקסט ערוך");
    expect(screen.text()).not.toContain("RAW-BODY");
    expect(statusText(screen)).not.toContain(SAVED);
  });

  it("does not save an empty text", async () => {
    const screen = await opened();
    (area(screen).props.onChange as (e: object) => void)({ target: { value: "  " } });
    await submit(screen);
    expect(alertText(screen)).toBe("יש למלא את תוכן הסיכום");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("test_assistant_has_no_write_tools: the chat sends only role and content to ai-service", async () => {
    const screen = await opened();
    saveAnswers();
    await submit(screen);
    const toAi = fetchMock.mock.calls.filter(([url]) => url === AI);
    expect(toAi).toHaveLength(1);
    // role and content of each message, and the id of the conversation: nothing else.
    expect(Object.keys(JSON.parse(toAi[0][1].body))).toEqual(["messages", "session_id"]);
  });
});

describe("a failed message", () => {
  // Named: fixed Hebrew errors, never a service body, and no retry on its own.
  it.each([
    ["a 500", () => answer({ detail: "RAW-BODY" }, 500)],
    ["a 502", () => answer({ detail: "RAW-BODY" }, 502)],
    ["a timeout", () => fetchMock.mockRejectedValue(new DOMException("", "TimeoutError"))],
    ["unreachable", () => fetchMock.mockRejectedValue(new TypeError("connect ECONNREFUSED http://ai.test:8003"))],
    ["a reply of another shape", () => answer({ reply: "RAW-BODY" })],
    ["a patient id that is not one", () => answer(reply({ reply: "RAW-BODY", patient_id: "a/../b" }))],
  ])("says the brief may be saved on %s, and gives the message back", async (_, arrange) => {
    arrange();
    const screen = open();
    await send(screen, "תקציר לנועה");
    expect(alertText(screen)).toBe(FAILED);
    expect(screen.text()).not.toContain("RAW-BODY");
    expect(screen.text()).not.toContain("ai.test");
    expect(messages(screen)).toEqual([]);
    expect(input(screen).props.value).toBe("תקציר לנועה");
    expect(screen.find(SEND)!.props.disabled).toBe(false);
    expect(fetchMock.mock.calls.length).toBeLessThanOrEqual(1);
  });

  it.each([
    [403, "אין לך הרשאה לפעולה הזו."],
    [422, "חלק מהפרטים שהוזנו אינם תקינים."],
  ])("shows the fixed message for HTTP %i", async (status, message) => {
    answer({ detail: "RAW-BODY" }, status);
    const screen = open();
    await send(screen, "שאלה");
    expect(alertText(screen)).toBe(message);
  });

  it("can be sent again, and the failed turn is not in the history twice", async () => {
    answer(reply());
    const screen = open();
    await send(screen, "ראשונה");
    answer({}, 502);
    await send(screen, "שנייה");
    expect(messages(screen)).toHaveLength(2);
    answer(reply({ reply: "REPLY-TWO" }));
    screen.click(SEND);
    await done(screen);
    expect(sent().messages.map((m) => m.content)).toEqual(["ראשונה", "REPLY-ONE", "שנייה"]);
    expect(alertText(screen)).toBe("");
    expect(textOf(messages(screen)[3])).toContain("REPLY-TWO");
  });

  // The browser could not reach the Next server: the conversation stays on the screen.
  it("shows the same message when the action itself fails", async () => {
    const actions = await import("./actions");
    vi.spyOn(actions, "sendMessageAction").mockRejectedValue(new TypeError("Failed to fetch"));
    const screen = open();
    await send(screen, "שאלה");
    expect(alertText(screen)).toBe(FAILED);
    expect(input(screen).props.value).toBe("שאלה");
  });

  it("logs nothing", async () => {
    const spies = (["log", "info", "warn", "error", "debug"] as const).map((name) => vi.spyOn(console, name));
    answer({ detail: "RAW-BODY" }, 502);
    await send(open(), "שאלה");
    for (const spy of spies) expect(spy).not.toHaveBeenCalled();
  });
});

type Node = ReturnType<Screen["nodes"]>[number];
const within = (node: Node | string): Node[] => (typeof node === "string" ? [] : [node, ...node.children.flatMap(within)]);
const hasClass = (node: Node, name: string) => String(node.props.className ?? "").includes(name);
const sendCss = () => readFileSync(new URL("../../../components/SendButton.module.css", import.meta.url), "utf8");
const composerCss = () => readFileSync(new URL("../../../components/Composer.module.css", import.meta.url), "utf8");
const assistantCss = () => readFileSync(new URL("./assistant.module.css", import.meta.url), "utf8");

describe("the chat header", () => {
  // Named: the mark, the name as the h1, a tagline, and the unsaved notice as a small muted line.
  it("test_header_has_the_round_mark_the_name_the_tagline_and_the_unsaved_notice", async () => {
    const html = renderToStaticMarkup(await Page());
    expect(html).toContain("<h1>Togepy</h1>");
    expect(html).toContain("העוזר האישי של הקליניקה");
    expect(html).toContain('width="40"');
    expect(html.indexOf("<svg")).toBeLessThan(html.indexOf("<h1>"));
    expect(html).toContain("השיחה לא נשמרת: יציאה מהמסך מוחקת אותה.");
    expect(assistantCss()).toMatch(/\.notice \{[^}]*color: var\(--stone\);[^}]*font-size: var\(--text-sm\)/);
  });
});

describe("the messages as bubbles", () => {
  it("keeps the log, the list and the latest-answer focus", async () => {
    answer(reply());
    const screen = open();
    await send(screen, "שאלה");
    const log = screen.nodes().find((n) => n.props.role === "log")!;
    expect(within(log).some((n) => n.type === "ol")).toBe(true);
    const [mine, theirs] = messages(screen);
    expect(mine.type).toBe("li");
    expect(theirs.type).toBe("li");
    expect(theirs.props.tabIndex).toBe(-1); // the newest answer takes the focus
    expect(mine.props.tabIndex).toBeUndefined();
  });

  // Named: the two sides.
  it("test_bubbles_the_therapist_in_mist_and_togepy_in_surface_with_a_thin_border", async () => {
    answer(reply());
    const screen = open();
    await send(screen, "שאלה");
    const [mine, theirs] = messages(screen);
    expect(hasClass(mine, "user")).toBe(true);
    expect(hasClass(theirs, "assistant")).toBe(true);
    const css = assistantCss();
    expect(css).toMatch(/\.user \.bubble \{[^}]*background: var\(--mist\)/);
    expect(css).toMatch(/\.assistant \.bubble \{[^}]*background: var\(--surface\);[^}]*border: 1px solid var\(--rule\)/);
    // Each side has its own edge: the therapist at the start, Togepy at the end.
    expect(css).toMatch(/\.user \{[^}]*justify-content: flex-start/);
    expect(css).toMatch(/\.assistant \{[^}]*justify-content: flex-end/);
    expect(css).not.toMatch(/\b(left|right)\b/);
  });

  it("puts Togepy's avatar after its bubble (the left in RTL), with mirrored tails, using logical properties", () => {
    const css = assistantCss();
    expect(css).toMatch(/\.mark \{[^}]*order: 1/);
    expect(css).toMatch(/\.user \.bubble \{[^}]*border-end-start-radius: var\(--s1\)/);
    expect(css).toMatch(/\.assistant \.bubble \{[^}]*border-end-end-radius: var\(--bubble-tail\)/);
    expect(css).toMatch(/\.turns \{[^}]*--bubble-tail: 6px/); // Togepy's tail is 6px; the therapist's stays at --s1
    expect(css).toMatch(/\.turn \{[^}]*align-items: flex-end/); // the avatar sits at the bottom
  });

  it("makes the patient icon buttons at least 44px square", () => {
    const css = assistantCss();
    const block = css.slice(css.indexOf(".miniAction"), css.indexOf("/* The summary form"));
    expect(block).toContain("min-block-size: var(--tap)");
    expect(block).toContain("min-inline-size: var(--tap)");
  });

  it("has less room inside a group than between groups", () => {
    const css = assistantCss();
    expect(css).toMatch(/\.turn \{[^}]*margin-block-start: var\(--s1\)/);
    expect(css).toMatch(/\.groupStart \{[^}]*margin-block-start: var\(--s4\)/);
  });

  // Named: the mark is for the first bubble of a Togepy group.
  it("test_group_mark_is_on_the_first_togepy_bubble_of_a_group_only", async () => {
    const turns = [{ role: "user" }, { role: "assistant" }, { role: "assistant" }, { role: "user" }] as const;
    expect(turns.map((_, at) => startsGroup([...turns], at))).toEqual([true, true, false, true]);
    answer(reply());
    const screen = open();
    await send(screen, "שאלה");
    const [mine, theirs] = messages(screen);
    expect(within(theirs).some((n) => n.type === "svg")).toBe(true);
    expect(within(mine).some((n) => n.type === "svg")).toBe(false);
    // Spoken as a name for a screen reader, in each bubble.
    expect(textOf(theirs)).toContain("Togepy");
    expect(textOf(mine)).toContain("אני");
  });

  // Named: a reply with a brief keeps everything inside its bubble.
  it("test_brief_sources_caution_and_action_buttons_stay_inside_the_togepy_bubble", async () => {
    answer(
      reply({
        patient_id: "patient-1",
        brief: BRIEF,
        handbook_sources: [SOURCE],
        patients: [
          { patient_id: "patient-1", display_name: "נועה" },
          { patient_id: "patient-2", display_name: "יוסי" },
        ],
      }),
    );
    const screen = open();
    await send(screen, "תקציר לנועה");
    const bubble = within(messages(screen)[1]).find((n) => hasClass(n, "bubble"))!;
    const inside = within(bubble);
    const text = textOf(bubble);
    expect(text).toContain("תקציר לפני פגישה");
    expect(text).toContain("SENTENCE-ONE");
    expect(text).toContain(LABEL); // the caution box
    expect(inside.some((n) => n.type === "button" && textOf(n) === SAVE)).toBe(true);
    for (const name of ["לדף המטופל/ת", "לדף של יוסי", "הכנת תקציר ליוסי"]) {
      expect(inside.some((n) => n.type === "a" && (textOf(n) === name || n.props["aria-label"]?.toString().startsWith(name)))).toBe(true);
    }
    // A bubble with a brief takes the full width.
    expect(hasClass(bubble, "wide")).toBe(true);
    expect(assistantCss()).toMatch(/\.wide \{[^}]*inline-size: 100%/);
  });

  it("does not make a plain reply full width", async () => {
    answer(reply());
    const screen = open();
    await send(screen, "שאלה");
    expect(hasClass(within(messages(screen)[1]).find((n) => hasClass(n, "bubble"))!, "wide")).toBe(false);
  });
});

describe("the composer", () => {
  // Named: one row, a hidden label and a round send button.
  it("test_composer_is_one_row_with_a_hidden_label_and_a_round_send_button", () => {
    const screen = open();
    const area = input(screen);
    const label = screen.nodes().find((n) => n.type === "label")!;
    expect(textOf(label)).toBe("ההודעה שלך");
    expect(label.props.className).toBe("visually-hidden");
    expect(label.props.htmlFor).toBe(area.props.id);
    expect(area.props.rows).toBe(1);
    const send = screen.find(SEND)!;
    expect(send.props["aria-label"]).toBe(SEND);
    expect(textOf(send)).toBe(""); // an icon, named for a screen reader
    const css = assistantCss();
    // The composer is the shared Composer now: a full-width field, then a row of buttons (decision 38(d) replaced).
    const composer = composerCss();
    expect(css).toMatch(/\.compose \{[^}]*margin-block-start/);
    expect(composer).toMatch(/\.actions \{[^}]*display: flex[^}]*justify-content: flex-end/);
    expect(sendCss()).toMatch(/\.send \{[^}]*border-radius: 50%/);
    expect(composer).toMatch(/\.area \{[^}]*inline-size: 100%[^}]*max-block-size/); // about five rows, then it scrolls
  });

  it("points the send icon to the inline end, which is the left in right-to-left", () => {
    expect(sendCss()).toMatch(/\.icon \{[^}]*transform: scaleX\(-1\)/);
  });

  it("shows a small spinner in the send button while waiting", async () => {
    let respond!: (response: Response) => void;
    fetchMock.mockImplementation(() => new Promise<Response>((resolve) => (respond = resolve)));
    const screen = open();
    expect(within(screen.find(SEND)!).some((n) => n.type === "i")).toBe(false);
    type(screen, "שאלה");
    screen.click(SEND);
    expect(within(screen.find(SEND)!).filter((n) => n.type === "i")).toHaveLength(12);
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
    respond(jsonResponse(reply()));
    await done(screen);
  });

  // Named: the helper line is gone, and nothing points at it.
  it("test_no_hint_text_and_no_dangling_aria_describedby", () => {
    const screen = open();
    const all = screen.nodes();
    expect(screen.text()).not.toContain("לשליחה");
    expect(screen.text()).not.toContain("Shift+Enter");
    expect(all.some((n) => n.type === "code")).toBe(false);
    const ids = new Set(all.map((n) => n.props.id).filter(Boolean));
    for (const node of all.filter((n) => n.props["aria-describedby"])) expect(ids.has(node.props["aria-describedby"])).toBe(true);
    expect(input(screen).props["aria-describedby"]).toBeUndefined();
    const source = readFileSync(new URL("./AssistantChat.tsx", import.meta.url), "utf8");
    expect(source).not.toContain("SendHint");
    expect(existsSync(new URL("../../../components/SendHint.tsx", import.meta.url))).toBe(false);
  });
});

describe("dictation in the chat", () => {
  const MIC = "הכתבה בקול";
  const FINISH = "סיום ההכתבה";
  const CANCEL = "ביטול ההכתבה";
  const hasClass = (node: ReturnType<Screen["nodes"]>[number], name: string) => String(node.props.className ?? "").includes(name);
  const supported = () => {
    vi.stubGlobal("webkitSpeechRecognition", FakeRecognition);
    FakeRecognition.instances = [];
    const screen = open();
    screen.nodes();
    flushEffects();
    return screen;
  };

  it("test_chat_composer_is_a_full_width_field_then_the_mic_and_send_row", () => {
    const screen = supported();
    const box = screen.nodes().find((n) => hasClass(n, "compose"))!;
    const parts = box.children.filter((c): c is ReturnType<Screen["nodes"]>[number] => typeof c !== "string");
    expect(parts.map((part) => part.type)).toEqual(["textarea", "div"]);
    expect(parts[1].children.map((c) => (typeof c === "string" ? c : c.props["aria-label"]))).toEqual([MIC, SEND]);
    expect(screen.nodes().find((n) => n.props.role === "group" && n.props["aria-label"] === "שאלות מוכנות")).toBeDefined(); // the chips are as before
  });

  it("shows no microphone without browser support", () => {
    const screen = open();
    screen.nodes();
    flushEffects();
    expect(screen.find(MIC)).toBeUndefined();
  });

  it("test_chat_recording_row_then_check_fills_the_field_and_sending_is_still_a_tap", async () => {
    answer(reply());
    const screen = supported();
    type(screen, "שלום");
    screen.click(MIC);
    expect(input(screen)).toBeUndefined();
    expect(screen.find(CANCEL)).toBeDefined();
    FakeRecognition.last().say("עולם");
    screen.click(FINISH);
    expect(input(screen).props.value).toBe("שלום עולם");
    expect(fetchMock).not.toHaveBeenCalled(); // dictation never sends
    screen.click(SEND);
    await done(screen);
    expect(sent().messages).toEqual([{ role: "user", content: "שלום עולם" }]);
  });

  it("test_chat_x_discards", () => {
    const screen = supported();
    type(screen, "שלום");
    screen.click(MIC);
    FakeRecognition.last().say("עולם");
    screen.click(CANCEL);
    expect(input(screen).props.value).toBe("שלום");
  });

  it("test_chat_chip_tap_stops_dictation", async () => {
    answer(reply());
    const screen = supported();
    screen.click(MIC);
    FakeRecognition.last().say("טיוטה");
    screen.click(READY_QUESTIONS[0]);
    await done(screen);
    expect(FakeRecognition.last().aborted).toBe(1);
    expect(sent().messages.map((m) => m.content)).toEqual([READY_QUESTIONS[0]]);
    expect(input(screen).props.value).toBe(""); // what was heard is not kept
  });

  it("test_chat_mic_is_off_while_waiting", async () => {
    let respond!: (response: Response) => void;
    fetchMock.mockImplementation(() => new Promise<Response>((resolve) => (respond = resolve)));
    const screen = supported();
    type(screen, "שאלה");
    screen.click(SEND);
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(screen.find(MIC)!.props.disabled).toBe(true);
    respond(jsonResponse(reply()));
    await done(screen);
    expect(screen.find(MIC)!.props.disabled).toBe(false);
  });

  it("test_chat_dictation_error_is_a_fixed_alert", () => {
    const screen = supported();
    screen.click(MIC);
    FakeRecognition.last().fail("not-allowed");
    expect(alertText(screen)).toBe("אין הרשאה למיקרופון. אפשר לאשר אותה בהגדרות הדפדפן.");
  });
});

// Wave 2: the assistant proposes a save, and only the button runs it.
describe("a proposed save", () => {
  const AI_BASE = "http://ai.test:8003";
  const PROPOSAL_ID = "0b6c1d4e-8f3a-4c2b-9d7e-1a2b3c4d5e6f";
  const CARD = "הצעה לשמירה: סיכום כללי עבור דנה דמיונית\n\nשורה ראשונה של הסיכום.\nשורה שנייה.";
  const proposal = { proposal_id: PROPOSAL_ID, card_text: CARD, action: "save_summary" };
  const SAVE_LABEL = "שמירה";
  const CANCEL_LABEL = "ביטול";
  const PENDING_SAVE = "שומר...";
  const PENDING_CANCEL = "מבטל...";
  const SUCCESS = "הסיכום נשמר בתיק של המטופל/ת.";
  const GONE = "ההצעה כבר טופלה, הוחלפה או שפג תוקפה. אפשר לבקש הצעה חדשה.";
  const FAILED_SAVE = "השמירה נכשלה ולא נשמר דבר. אפשר לבקש הצעה חדשה.";

  const withCard = async () => {
    answer(reply({ reply: "ההצעה מוצגת בכרטיס.", proposal }));
    const screen = open();
    await send(screen, "צור סיכום לדנה");
    return screen;
  };
  const route = (confirm: Response | (() => Promise<Response>)) =>
    fetchMock.mockImplementation(async (url: string) => {
      if (url === `${AI_BASE}/assistant/messages`) return jsonResponse(reply({ reply: "ההצעה מוצגת בכרטיס.", proposal }));
      return typeof confirm === "function" ? confirm() : confirm;
    });
  const actionCalls = () => fetchMock.mock.calls.filter(([url]) => String(url).includes("/assistant/actions/"));
  const outcomeText = (screen: Screen) => `${statusText(screen)}${alertText(screen)}`;
  // Press, then wait for the fixed message under the card.
  const pressed = async (screen: Screen, label: string) => {
    screen.click(label);
    await vi.waitFor(() => expect(outcomeText(screen)).not.toBe(""));
  };

  it("test_the_card_shows_the_full_text_as_plain_text_with_its_line_breaks", async () => {
    const screen = await withCard();
    const card = screen.nodes().find((n) => textOf(n) === CARD)!;
    expect(card.type).toBe("p");
    expect(card.props.dir).toBe("auto"); // the Hebrew reads right to left
    expect(String(card.props.className)).toContain("text"); // white-space: pre-wrap keeps the line breaks
    expect(card.props.dangerouslySetInnerHTML).toBeUndefined();
    expect(screen.find(SAVE_LABEL)).toBeDefined();
    expect(screen.find(CANCEL_LABEL)).toBeDefined();
  });

  it("test_the_conversation_id_goes_with_each_message_and_is_the_same", async () => {
    answer(reply());
    const screen = open();
    await send(screen, "ראשונה");
    await send(screen, "שנייה");
    const [first, second] = [body(0).session_id, body(1).session_id];
    expect(first).toMatch(/^[0-9A-Za-z_-]{8,64}$/);
    expect(second).toBe(first);
  });

  it("test_confirm_sends_the_proposal_and_the_conversation_id_with_the_therapist_token", async () => {
    route(jsonResponse({ proposal_id: PROPOSAL_ID, status: "executed" }));
    const screen = open();
    await send(screen, "צור סיכום");
    await pressed(screen, SAVE_LABEL);
    const [[url, init]] = actionCalls();
    expect(url).toBe(`${AI_BASE}/assistant/actions/${PROPOSAL_ID}/confirm`);
    expect(init.method).toBe("POST");
    expect(init.headers.Authorization).toBe(`Bearer ${therapist}`);
    expect(JSON.parse(init.body)).toEqual({ session_id: body(0).session_id });
    expect(statusText(screen)).toBe(SUCCESS);
    expect(body(0).session_id).toBeDefined();
  });

  it("test_confirm_success_is_a_fixed_message_and_the_page_is_read_again", async () => {
    const refresh = vi.fn();
    vi.spyOn(await import("next/navigation"), "useRouter").mockReturnValue({ refresh } as never);
    route(jsonResponse({ proposal_id: PROPOSAL_ID, status: "executed" }));
    const screen = open();
    await send(screen, "צור סיכום");
    await pressed(screen, SAVE_LABEL);
    expect(statusText(screen)).toBe(SUCCESS);
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("test_the_buttons_are_off_after_one_click_and_a_second_click_sends_nothing", async () => {
    let finish!: (response: Response) => void;
    route(() => new Promise<Response>((resolve) => (finish = resolve)));
    const screen = open();
    await send(screen, "צור סיכום");
    const confirmClick = screen.find(SAVE_LABEL)!.props.onClick as () => void;
    const cancelClick = screen.find(CANCEL_LABEL)!.props.onClick as () => void;
    screen.click(SAVE_LABEL);
    // A click that still reaches the handler (a double tap before the next render) does nothing.
    confirmClick();
    cancelClick();
    await vi.waitFor(() => expect(actionCalls()).toHaveLength(1));
    // Pending: the clicked button says so and shows a spinner, and both stay off.
    const pending = screen.find(PENDING_SAVE)!;
    expect(pending.props.disabled).toBe(true);
    expect(pending.props["aria-busy"]).toBe(true);
    expect(screen.find(CANCEL_LABEL)!.props.disabled).toBe(true);
    expect(screen.find(CANCEL_LABEL)!.props["aria-busy"]).toBe(false);
    finish(jsonResponse({ proposal_id: PROPOSAL_ID, status: "executed" }));
    await vi.waitFor(() => expect(outcomeText(screen)).toBe(SUCCESS));
    expect(actionCalls()).toHaveLength(1);
    // A final state removes the buttons: nothing is left to press a second time.
    expect(screen.find(SAVE_LABEL)).toBeUndefined();
    expect(screen.find(CANCEL_LABEL)).toBeUndefined();
  });

  it("test_cancel_calls_the_cancel_route_and_says_nothing_was_saved", async () => {
    route(jsonResponse({ proposal_id: PROPOSAL_ID, status: "cancelled" }));
    const screen = open();
    await send(screen, "צור סיכום");
    await pressed(screen, CANCEL_LABEL);
    expect(actionCalls()[0][0]).toBe(`${AI_BASE}/assistant/actions/${PROPOSAL_ID}/cancel`);
    expect(statusText(screen)).toBe("ההצעה בוטלה ושום דבר לא נשמר.");
  });

  it("test_cancel_shows_its_own_pending_label_and_both_buttons_are_removed_after_it", async () => {
    let finish!: (response: Response) => void;
    route(() => new Promise<Response>((resolve) => (finish = resolve)));
    const screen = open();
    await send(screen, "צור סיכום");
    screen.click(CANCEL_LABEL);
    await vi.waitFor(() => expect(actionCalls()).toHaveLength(1));
    expect(screen.find(PENDING_CANCEL)!.props.disabled).toBe(true);
    expect(screen.find(PENDING_CANCEL)!.props["aria-busy"]).toBe(true);
    expect(screen.find(SAVE_LABEL)!.props.disabled).toBe(true);
    finish(jsonResponse({ proposal_id: PROPOSAL_ID, status: "cancelled" }));
    await vi.waitFor(() => expect(statusText(screen)).toBe("ההצעה בוטלה ושום דבר לא נשמר."));
    expect(screen.find(SAVE_LABEL)).toBeUndefined();
    expect(screen.find(CANCEL_LABEL)).toBeUndefined();
    expect(screen.find(PENDING_CANCEL)).toBeUndefined();
  });

  // Named: after every final state no button of the card is left in the DOM, only the message.
  it.each([
    ["saved", SAVE_LABEL, jsonResponse({ proposal_id: PROPOSAL_ID, status: "executed" })],
    ["cancelled", CANCEL_LABEL, jsonResponse({ proposal_id: PROPOSAL_ID, status: "cancelled" })],
    ["gone", SAVE_LABEL, jsonResponse({ detail: "x" }, 409)],
    ["failed with nothing saved", SAVE_LABEL, jsonResponse({ detail: "x", outcome: "not_saved" }, 502)],
    ["unknown outcome", SAVE_LABEL, jsonResponse({ detail: "x" }, 504)],
  ])("test_no_button_is_left_after_a_final_state_%s", async (_name, label, response) => {
    route(response);
    const screen = open();
    await send(screen, "צור סיכום");
    await pressed(screen, label);
    const labels = [SAVE_LABEL, CANCEL_LABEL, PENDING_SAVE, PENDING_CANCEL];
    for (const name of labels) expect(screen.find(name)).toBeUndefined();
    // The only buttons left on the screen are the chat's own (send and the ready questions), none of the card's.
    expect(screen.nodes().filter((n) => n.type === "button" && labels.includes(textOf(n)))).toEqual([]);
  });

  it("test_the_final_message_is_in_a_polite_live_region_and_takes_the_focus", async () => {
    route(jsonResponse({ proposal_id: PROPOSAL_ID, status: "executed" }));
    const screen = open();
    await send(screen, "צור סיכום");
    const region = () => screen.nodes().find((n) => n.props["aria-live"] === "polite" && textOf(n).includes(SUCCESS));
    expect(screen.nodes().some((n) => n.props["aria-live"] === "polite" && textOf(n) === "")).toBe(true); // there before the message
    await pressed(screen, SAVE_LABEL);
    expect(region()).toBeDefined();
    const message = screen.nodes().find((n) => n.props.role === "status" && textOf(n) === SUCCESS)!;
    expect(message.props.tabIndex).toBe(-1); // focusable by code: the focus goes here when the buttons go
    expect(String(message.props.className)).toContain("saved"); // the check mark and the bolder style
  });

  it("test_the_card_styles_have_no_loading_cursor_on_a_plain_disabled_button_and_a_bold_message", () => {
    const button = readFileSync(new URL("../../../components/Button.module.css", import.meta.url), "utf8");
    expect(button).toMatch(/\.button:disabled\s*\{[^}]*cursor:\s*default/);
    expect(button).toMatch(/\.button\[aria-busy="true"\]:disabled\s*\{[^}]*cursor:\s*progress/);
    expect(button).not.toMatch(/\.button:disabled\s*\{[^}]*cursor:\s*progress/);
    const css = readFileSync(new URL("./assistant.module.css", import.meta.url), "utf8");
    expect(css).toMatch(/\.outcome\s*\{[^}]*font-weight:\s*700/);
  });

  const UNKNOWN = "לא התקבל אישור שהסיכום נשמר. בדקו ברשימת הסיכומים של המטופל/ת לפני שמבקשים הצעה חדשה.";
  // The service's own text is never shown: a fixed Hebrew message for each failure. "Nothing was saved"
  // is said only when it is certain (4xx, or a 502 of the route marked "not_saved").
  it.each([
    [404, undefined, GONE],
    [409, undefined, GONE],
    [403, undefined, "אין לך הרשאה לפעולה הזו."],
    [502, "not_saved", FAILED_SAVE],
    [502, "unknown", UNKNOWN],
    [502, undefined, UNKNOWN], // a proxy's 502: the request may have reached the service
    [500, undefined, UNKNOWN],
    [503, undefined, UNKNOWN],
    [504, undefined, UNKNOWN],
  ])("test_a_%i_with_outcome_%s_on_confirm_shows_a_fixed_message", async (status, outcome, message) => {
    route(jsonResponse({ detail: "RAW-BACKEND-TEXT דנה דמיונית", ...(outcome ? { outcome } : {}) }, status));
    const screen = open();
    await send(screen, "צור סיכום");
    await pressed(screen, SAVE_LABEL);
    expect(alertText(screen)).toBe(message);
    expect(JSON.stringify(screen.nodes().map(textOf))).not.toContain("RAW-BACKEND-TEXT");
    expect(screen.find(SAVE_LABEL)).toBeUndefined(); // not sent a second time, whatever the outcome: no button is left
    expect(screen.find(CANCEL_LABEL)).toBeUndefined();
  });

  it("test_a_lost_connection_on_confirm_may_have_saved_so_it_does_not_say_nothing_was_saved", async () => {
    route(() => Promise.reject(new TypeError("fetch failed")));
    const screen = open();
    await send(screen, "צור סיכום");
    await pressed(screen, SAVE_LABEL);
    expect(alertText(screen)).toBe(UNKNOWN);
    expect(alertText(screen)).not.toContain("לא נשמר דבר");
  });

  it("test_a_response_that_is_not_json_on_confirm_is_unknown", async () => {
    route(new Response("<html>", { status: 200 }));
    const screen = open();
    await send(screen, "צור סיכום");
    await pressed(screen, SAVE_LABEL);
    expect(alertText(screen)).toBe(UNKNOWN);
  });

  it("test_a_failed_cancel_never_says_a_save_is_in_doubt", async () => {
    route(jsonResponse({ detail: "x" }, 500));
    const screen = open();
    await send(screen, "צור סיכום");
    await pressed(screen, CANCEL_LABEL);
    expect(alertText(screen)).toBe(FAILED_SAVE);
  });

  it("test_the_unknown_message_is_the_one_text_for_every_doubtful_case", async () => {
    const { confirmErrorMessage } = await import("../../../lib/assistant");
    for (const kind of ["failed", "timeout", "unavailable", "bad-response"] as const) expect(confirmErrorMessage(kind)).toBe(UNKNOWN);
    expect(confirmErrorMessage("failed", "not_saved")).toBe(FAILED_SAVE);
    expect(confirmErrorMessage("forbidden")).not.toContain("נשמר");
  });

  it("test_a_session_id_is_made_without_randomUUID_and_without_getRandomValues", async () => {
    const { newSessionId, isSessionId } = await import("../../../lib/assistant");
    const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
    expect(newSessionId()).toMatch(UUID); // the normal case
    vi.stubGlobal("crypto", { getRandomValues: (a: Uint8Array) => a.fill(7) });
    expect(newSessionId()).toMatch(UUID);
    expect(isSessionId(newSessionId())).toBe(true);
    vi.stubGlobal("crypto", undefined);
    const last = newSessionId();
    expect(last).toMatch(UUID);
    expect(isSessionId(last)).toBe(true);
    expect(newSessionId()).not.toBe(last);
  });

  it("test_the_chat_still_sends_when_randomUUID_does_not_exist", async () => {
    vi.stubGlobal("crypto", { getRandomValues: (a: Uint8Array) => a.map((_, i) => i * 3) });
    answer(reply());
    const screen = open();
    await send(screen, "שלום");
    expect(body().session_id).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("test_a_confirm_without_a_login_goes_to_login", async () => {
    token = patient;
    const { confirmActionAction } = await import("./actions");
    await expect(confirmActionAction(PROPOSAL_ID, "chat-session-0001")).rejects.toMatchObject({ url: "/login" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("test_confirm_401_sends_the_user_to_login", async () => {
    fetchMock.mockImplementation(async () => jsonResponse({}, 401));
    const { confirmActionAction, cancelActionAction } = await import("./actions");
    await expect(confirmActionAction(PROPOSAL_ID, "chat-session-0001")).rejects.toMatchObject({ url: "/login?error=expired" });
    await expect(cancelActionAction(PROPOSAL_ID, "chat-session-0001")).rejects.toMatchObject({ url: "/login?error=expired" });
  });

  it("test_the_actions_refuse_ids_that_do_not_look_right_and_call_nothing", async () => {
    const { confirmActionAction, cancelActionAction } = await import("./actions");
    for (const run of [confirmActionAction, cancelActionAction]) {
      expect(await run("../x", "chat-session-0001")).toEqual({ ok: false, message: "ההצעה לא תקינה. אפשר לבקש הצעה חדשה." });
      expect(await run(PROPOSAL_ID, "x")).toMatchObject({ ok: false });
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  describe("buttons for meetings without a summary", () => {
    const ITEMS = [
      { patient_name: "דנה דמיונית", when: "יום שני, 07.12, 09:00" },
      { patient_name: "יואב דמיוני", when: "יום שלישי, 08.12, 10:00" },
    ];
    const WRITE = (name: string, when: string) => `כתוב סיכום ל${name}, ${when}`;
    const sentBodies = () => fetchMock.mock.calls.filter(([url]) => String(url).endsWith("/assistant/messages")).map((_, call) => body(call));

    it("test_one_button_per_meeting_is_built_from_the_service_field", async () => {
      answer(reply({ missing_summaries: ITEMS }));
      const screen = open();
      await send(screen, "כמה פגישות בלי סיכום?");
      for (const item of ITEMS) expect(screen.find(WRITE(item.patient_name, item.when))).toBeDefined();
      expect(screen.nodes().filter((n) => n.type === "button" && textOf(n) === "כתוב סיכום")).toHaveLength(2);
    });

    it("test_a_reply_without_the_field_or_with_the_model_text_alone_shows_no_summary_button", async () => {
      answer(reply({ reply: "יש פגישה ללא סיכום עם דנה דמיונית." }));
      const screen = open();
      await send(screen, "כמה פגישות בלי סיכום?");
      expect(screen.nodes().filter((n) => n.type === "button" && textOf(n) === "כתוב סיכום")).toEqual([]);
    });

    it("test_the_button_sends_the_fixed_message_through_the_normal_path_with_no_ids_and_only_once", async () => {
      answer(reply({ missing_summaries: ITEMS }));
      const screen = open();
      await send(screen, "כמה פגישות בלי סיכום?");
      const name = WRITE(ITEMS[0].patient_name, ITEMS[0].when);
      const click = screen.find(name)!.props.onClick as () => void;
      answer(reply({ reply: "ההצעה מוצגת בכרטיס." }));
      screen.click(name);
      await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
      await done(screen);
      expect(fetchMock).toHaveBeenCalledTimes(2);
      const second = sentBodies()[1];
      expect(second.messages.at(-1)).toEqual({ role: "user", content: "צור סיכום לדנה דמיונית" });
      // The same body as a typed message: the messages and the conversation id, no patient or therapist id.
      expect(Object.keys(second).sort()).toEqual(["messages", "session_id"]);
      expect(JSON.stringify(second)).not.toMatch(/patient_id|therapist_id|patient-/);
      expect(second.session_id).toBe(sentBodies()[0].session_id);
      // Used up: disabled, and a click that still reaches the handler sends nothing more.
      click();
      await done(screen);
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(screen.find(name)!.props.disabled).toBe(true);
    });

    it("test_a_click_while_a_message_is_waiting_sends_nothing_and_does_not_use_the_button_up", async () => {
      let respond!: (response: Response) => void;
      answer(reply({ missing_summaries: ITEMS }));
      const screen = open();
      await send(screen, "כמה פגישות בלי סיכום?");
      fetchMock.mockImplementation(() => new Promise<Response>((resolve) => (respond = resolve)));
      type(screen, "שאלה אחרת");
      screen.click(SEND);
      await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
      expect(screen.find(WRITE(ITEMS[1].patient_name, ITEMS[1].when))!.props.disabled).toBe(true);
      (screen.find(WRITE(ITEMS[1].patient_name, ITEMS[1].when))!.props.onClick as () => void)();
      expect(fetchMock).toHaveBeenCalledTimes(2);
      respond(jsonResponse(reply()));
      await done(screen);
    });

    const PENDING = (name: string, when: string) => `יוצר סיכום ל${name}, ${when}`;
    /** The chat section, with a fake element in its ref so a scroll request can be seen. */
    const watchScroll = (screen: Screen) => {
      const scrollIntoView = vi.fn();
      const chat = screen.nodes().find((n) => n.type === "section")!;
      (chat.props.ref as { current: unknown }).current = { scrollIntoView };
      return scrollIntoView;
    };
    const motion = (reduce: boolean) => {
      vi.stubGlobal("requestAnimationFrame", (run: () => void) => (run(), 0));
      vi.stubGlobal("matchMedia", (query: string) => ({ matches: reduce && query === "(prefers-reduced-motion: reduce)" }));
    };
    // A click asks for a scroll on the next frame. Node has no frame and no media queries.
    beforeEach(() => motion(false));

    /** Opens the chat with the two buttons, then holds the next answer until `respond` is called. */
    const holdNext = async () => {
      let respond!: (response: Response) => void;
      answer(reply({ missing_summaries: ITEMS }));
      const screen = open();
      await send(screen, "כמה פגישות בלי סיכום?");
      fetchMock.mockImplementation(() => new Promise<Response>((resolve) => (respond = resolve)));
      return { screen, respond: (response: Response) => respond(response) };
    };

    it("test_a_summary_button_shows_a_spinner_and_is_disabled_and_busy_while_its_request_waits", async () => {
      const { screen, respond } = await holdNext();
      const [first, second] = ITEMS;
      screen.click(WRITE(first.patient_name, first.when));
      await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
      const pending = screen.find(PENDING(first.patient_name, first.when))!;
      expect(pending.props["aria-busy"]).toBe(true);
      expect(pending.props.disabled).toBe(true);
      expect(textOf(pending)).toBe("יוצר סיכום…");
      expect(typeof pending.children[0]).not.toBe("string"); // the spinner comes before the label
      // The chat runs one request at a time: the other meeting's button waits too, without a spinner.
      const other = screen.find(WRITE(second.patient_name, second.when))!;
      expect(other.props.disabled).toBe(true);
      expect(other.props["aria-busy"]).toBeFalsy();
      respond(jsonResponse(reply({ reply: "ההצעה מוצגת בכרטיס." })));
      await done(screen);
    });

    it("test_a_summary_button_scrolls_the_chat_to_its_end_smoothly", async () => {
      const { screen, respond } = await holdNext();
      const scroll = watchScroll(screen);
      screen.click(WRITE(ITEMS[0].patient_name, ITEMS[0].when));
      expect(scroll).toHaveBeenCalledWith({ block: "end", behavior: "smooth" });
      await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
      respond(jsonResponse(reply()));
      await done(screen);
    });

    it("test_a_summary_button_scrolls_at_once_with_reduced_motion", async () => {
      motion(true);
      const { screen, respond } = await holdNext();
      const scroll = watchScroll(screen);
      screen.click(WRITE(ITEMS[0].patient_name, ITEMS[0].when));
      expect(scroll).toHaveBeenCalledWith({ block: "end", behavior: "instant" });
      await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
      respond(jsonResponse(reply()));
      await done(screen);
    });

    it("test_the_spinner_ends_with_the_reply_and_the_button_stays_used", async () => {
      const { screen, respond } = await holdNext();
      const [first, second] = ITEMS;
      screen.click(WRITE(first.patient_name, first.when));
      await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
      respond(jsonResponse(reply({ reply: "ההצעה מוצגת בכרטיס." })));
      await done(screen);
      expect(screen.find(PENDING(first.patient_name, first.when))).toBeUndefined();
      const used = screen.find(WRITE(first.patient_name, first.when))!;
      expect(used.props.disabled).toBe(true);
      expect(used.props["aria-busy"]).toBeFalsy();
      expect(textOf(used)).toBe("כתוב סיכום");
      expect(screen.find(WRITE(second.patient_name, second.when))!.props.disabled).toBe(false);
    });

    it("test_the_spinner_ends_on_a_failure_and_the_button_can_be_pressed_again", async () => {
      const { screen, respond } = await holdNext();
      const name = WRITE(ITEMS[0].patient_name, ITEMS[0].when);
      screen.click(name);
      await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
      respond(jsonResponse({ reply: 5 })); // a reply the page cannot read: the chat shows its failure
      await done(screen);
      expect(alertText(screen)).toBe(FAILED);
      const again = screen.find(name)!;
      expect(again.props.disabled).toBe(false);
      expect(again.props["aria-busy"]).toBeFalsy();
      expect(textOf(again)).toBe("כתוב סיכום");
      answer(reply({ reply: "ההצעה מוצגת בכרטיס." }));
      screen.click(name);
      await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3));
      await done(screen);
      expect(body().messages.at(-1)).toEqual({ role: "user", content: "צור סיכום לדנה דמיונית" });
    });

    it("test_the_spinner_ends_when_the_request_throws", async () => {
      answer(reply({ missing_summaries: ITEMS }));
      const screen = open();
      await send(screen, "כמה פגישות בלי סיכום?");
      fetchMock.mockImplementation(async () => {
        throw new TypeError("network");
      });
      const name = WRITE(ITEMS[0].patient_name, ITEMS[0].when);
      screen.click(name);
      await done(screen);
      expect(screen.find(name)!.props.disabled).toBe(false);
      expect(screen.find(PENDING(ITEMS[0].patient_name, ITEMS[0].when))).toBeUndefined();
    });

    it("test_the_service_field_is_checked_and_capped_at_ten", async () => {
      const many = Array.from({ length: 11 }, (_, i) => ({ patient_name: `מטופל ${i}`, when: "x" }));
      answer(reply({ missing_summaries: many }));
      const screen = open();
      type(screen, "סיכום?");
      screen.click(SEND);
      await done(screen);
      expect(alertText(screen)).toBe(FAILED);
    });
  });

  it("test_the_chat_icons_are_fifteen_percent_smaller_and_the_buttons_keep_their_tap_area", async () => {
    const { ICON_SIZE } = await import("../../../components/ChatIcons");
    expect(ICON_SIZE).toBeCloseTo(22 * 0.85, 1);
    const css = readFileSync(new URL("./assistant.module.css", import.meta.url), "utf8");
    const mini = css.match(/\.miniAction\s*\{[^}]*\}/)![0];
    expect(mini).toContain("min-block-size: var(--tap)");
    expect(mini).toContain("min-inline-size: var(--tap)");
    expect(readFileSync(new URL("../../../app/globals.css", import.meta.url), "utf8")).toMatch(/--tap:\s*2\.75rem/); // 44px, over the 40px floor
  });

  it("a reply without a proposal shows no card", async () => {
    answer(reply());
    const screen = open();
    await send(screen, "שלום");
    expect(screen.find(SAVE_LABEL)).toBeUndefined();
  });

  it("test_the_message_action_sends_no_conversation_id_it_does_not_trust", async () => {
    answer(reply());
    await sendMessageAction([{ role: "user", content: "שאלה" }], "../bad");
    expect(body().session_id).toBeUndefined();
  });

  it("the card styles use logical properties only", () => {
    const css = readFileSync(new URL("./assistant.module.css", import.meta.url), "utf8");
    expect(css).not.toMatch(/(^|[\s;{])(left|right|margin-left|margin-right|padding-left|padding-right)\s*:/m);
  });
});
