// The therapist assistant. The real page, chat and action run; only fetch is fake.
import { existsSync, readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ASSISTANT_MESSAGES, startsGroup } from "../../../lib/assistant";
import { READY_QUESTIONS } from "../../../lib/ready-questions";
import { takeBriefRequest } from "../../../lib/reminder";
import { signToken } from "../../../lib/tokens";
import { jsonResponse, Redirect, TEST_ENV, TEST_TOKEN_SETTINGS } from "../../../test/env";
import { FakeRecognition } from "../../../test/fake-recognition";
import { flushEffects, mount, settle, strictRemount, textOf, unmount } from "../../../test/mini-react";

const therapist = signToken({ role: "therapist", therapistId: "therapist-demo", displayName: "דנה דמו" }, TEST_TOKEN_SETTINGS);
const patient = signToken(
  { role: "patient", patientId: "patient-1", therapistId: "therapist-demo", displayName: "נועה דמו" },
  TEST_TOKEN_SETTINGS,
);
let token = therapist;
vi.mock("react", async (original) => {
  const actual = await original<typeof import("react")>();
  const mini = await import("../../../test/mini-react");
  mini.outside.useContext = actual.useContext; // the static renders of the page
  return { ...actual, ...mini.hooks };
});
const cookies = vi.fn(async () => ({ get: () => (token ? { name: "tb_session", value: token } : undefined) }));
vi.mock("next/headers", () => ({ cookies: () => cookies() }));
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

vi.mock("next/link", () => ({ default: (props: Record<string, unknown>) => <a {...props} /> }));

const { AssistantChat } = await import("./AssistantChat");
const { ConversationProvider } = await import("./ConversationProvider");
const { NewChatButton, UnsavedNote } = await import("./NewChatButton");
const { sendMessageAction, createChatBriefAction } = await import("./actions");
const { GET: sessionRoute } = await import("../../session/route");
const { default: Page } = await import("./page");

const AI = "http://ai.test:8003/assistant/messages";
const NOTE_ID = "20261201T090000000000Z-0123456789abcdef";
const LABEL = "הצעה מתוך נוהלי המרפאה, לא אבחנה ולא המלצה טיפולית";
const SEND = "שליחת ההודעה";
const SAVE = "שמור כסיכום"; // removed in decision 49: Togepy saves no summary
const DATABASE_DOWN_BODY = "השירות אינו זמין כרגע, נסו שוב בעוד מספר דקות";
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

const OWNER = "therapist-demo";
// As on the screen: the provider is the therapist layout's, the "new chat" button the header's.
const open = (maxMessages = 12, owner = OWNER) =>
  mount(
    <ConversationProvider owner={OWNER} checkTimeoutMs={1000}>
      <NewChatButton />
      <AssistantChat maxMessages={maxMessages} owner={owner} />
    </ConversationProvider>,
  );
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
// The chat's session check, apart from the calls to the services: the real route answers it.
type Fetch = (url: string, init: RequestInit) => Promise<Response>;
let sessionMock: ReturnType<typeof vi.fn<Fetch>>;
const answer = (body: unknown, status = 200) => fetchMock.mockImplementation(async () => jsonResponse(body, status));
const body = (call = fetchMock.mock.calls.length - 1) =>
  JSON.parse(fetchMock.mock.calls[call][1].body) as { messages: { role: string; content: string }[]; session_id?: string };
// The messages only: the conversation id has its own tests below.
const sent = (call = fetchMock.mock.calls.length - 1) => ({ messages: body(call).messages });

beforeEach(() => {
  token = therapist;
  for (const [key, value] of Object.entries(TEST_ENV)) vi.stubEnv(key, value);
  fetchMock = vi.fn();
  sessionMock = vi.fn<Fetch>(async (_, init) => sessionRoute(new Request("http://localhost/session", init)));
  vi.stubGlobal("fetch", (url: string, init: RequestInit) => (url === "/session" ? sessionMock : (fetchMock as unknown as Fetch))(url, init));
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("who can use the assistant", () => {
  it("shows the chat to a therapist", async () => {
    const html = renderToStaticMarkup(<ConversationProvider owner={OWNER} checkTimeoutMs={1000}>{await Page()}</ConversationProvider>);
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
    await expect(sendMessageAction([{ role: "user", content: "שאלה" }])).resolves.toEqual({ ok: false, expired: true });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  // Said, not redirected: a redirect would move the tab from whatever screen it shows by then.
  it("a 401 is told to the chat, for a message and for a brief", async () => {
    answer({}, 401);
    await expect(sendMessageAction([{ role: "user", content: "שאלה" }])).resolves.toEqual({ ok: false, expired: true });
    await expect(createChatBriefAction("patient-1", OWNER)).resolves.toEqual({ ok: false, expired: true });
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
    expect(statusText(screen)).toBe("העוזר חושב");
    expect(textOf(messages(screen)[0])).toContain("שאלה");
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
    respond(jsonResponse(reply()));
    await done(screen);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(screen.find(SEND)!.props.disabled).toBe(false);
    expect(input(screen).props.readOnly).toBe(false);
    expect(statusText(screen)).toBe("");
  });

  it("shows only dots and a screen-reader label while waiting, and they stop at the reply", async () => {
    let respond!: (response: Response) => void;
    fetchMock.mockImplementation(() => new Promise<Response>((resolve) => (respond = resolve)));
    const screen = open();
    type(screen, "שאלה");
    screen.click(SEND);
    const status = screen.nodes().filter((n) => n.props.role === "status");
    expect(status).toHaveLength(1);
    const [label, dots] = status[0].children as ReturnType<Screen["nodes"]>;
    expect([label.props.className, textOf(label)]).toEqual(["visually-hidden", "העוזר חושב"]);
    expect(dots.props["aria-hidden"]).toBe("true");
    expect(dots.children).toHaveLength(3);
    expect(screen.text()).not.toContain("שתי דקות");
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
    respond(jsonResponse(reply()));
    await done(screen);
    expect(screen.nodes().some((n) => n.props.role === "status")).toBe(false);
  });

  it("stops the animation for prefers-reduced-motion and keeps the logical, RTL-safe styles", () => {
    const css = readFileSync(new URL("../../../components/Thinking.module.css", import.meta.url), "utf8");
    expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\)[^}]*\{[^}]*animation: none/);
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
  const put = (text: string, owner = OWNER) => store.set(KEY, JSON.stringify({ owner, text }));
  /** Render, then run the mount effects as the browser does. */
  const arrive = (screen: Screen) => {
    screen.text();
    flushEffects();
  };

  it("sends it once as the first message, shows the thinking indicator and clears it", async () => {
    answer(reply());
    put("  מה יש לי היום?  ");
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
    put("   ");
    arrive(open());
    expect(fetchMock).not.toHaveBeenCalled();
    expect(store.has(KEY)).toBe(false);
  });

  // A reload and the back button mount the screen again: nothing is left to send.
  it("does not send it again for a reload or the back button", async () => {
    answer(reply());
    put("שאלה");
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
    put("שאלה");
    expect(takeHandoff(OWNER)).toBe("שאלה");
    expect(takeHandoff(OWNER)).toBeNull();
  });

  it("test_another_therapists_handed_off_message_is_never_shown_or_sent_and_the_chat_says_so", () => {
    put("שאלה של א", "therapist-other");
    const screen = open();
    arrive(screen);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(store.size).toBe(0);
    expect(screen.text()).not.toContain("שאלה של א");
    expect(input(screen).props.value).toBe("");
    expect(alertText(screen)).toBe(ASSISTANT_MESSAGES.switched);
  });

  it("drops text with no owner, as an older version of the app left it", () => {
    store.set(KEY, "שאלה");
    arrive(open());
    expect(fetchMock).not.toHaveBeenCalled();
    expect(store.size).toBe(0);
  });

  it("test_a_message_sent_after_a_user_switch_does_not_vanish_silently", async () => {
    const replace = vi.fn();
    vi.stubGlobal("window", { location: { replace, pathname: "/therapist/assistant" } });
    token = signToken({ role: "therapist", therapistId: "therapist-other", displayName: "אחר" }, TEST_TOKEN_SETTINGS);
    const old = open();
    type(old, "שאלה");
    old.click(SEND);
    await vi.waitFor(() => expect(replace).toHaveBeenCalledWith("/therapist/assistant"));
    expect(alertText(old)).toBe(ASSISTANT_MESSAGES.switched); // the old page, until the load
    expect(fetchMock).not.toHaveBeenCalled();
    expect([...store.values()].join()).not.toContain("שאלה");
    vi.stubGlobal("window", undefined);
    const loaded = open(); // the full load
    arrive(loaded);
    expect(alertText(loaded)).toBe(ASSISTANT_MESSAGES.switched);
    const again = open();
    arrive(again);
    expect(alertText(again)).toBe("");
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

  // The conversation outlives the screen, so a link stays in the same tab.
  it("links each record source to the note on the patient's page, in the same tab", async () => {
    answer(reply({ patient_id: "patient-1", brief: BRIEF }));
    const screen = open();
    await send(screen, "תקציר לנועה");
    const links = screen.nodes().filter((n) => n.type === "a" && String(n.props.href).includes("#note-"));
    // The number after the sentence, then the same source in the list under the brief.
    const link = [`/therapist/patients/patient-1#note-${NOTE_ID}`, undefined, false];
    expect(links.map((a) => [a.props.href, a.props.target, a.props.prefetch])).toEqual([link, link]);
  });

  it.each([
    ["a brief", BRIEF],
    ["a brief with nothing in it", { ...BRIEF, status: "not_enough_information", record_sentences: [], suggestions: [] }],
  ])("offers under %s a link to the patient page and never a save", async (_, brief) => {
    answer(reply({ patient_id: "patient-1", brief }));
    const screen = open();
    await send(screen, "תקציר לנועה");
    const links = screen.nodes().filter((n) => n.type === "a" && !String(n.props.href).includes("#note-"));
    expect(links.map((a) => [textOf(a), a.props.href, a.props.target])).toEqual([["לדף המטופל/ת", "/therapist/patients/patient-1", undefined]]);
    expect(screen.find(SAVE)).toBeUndefined();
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

describe("dates in a text Togepy wrote", () => {
  const DATED = {
    ...BRIEF,
    record_sentences: [{ ...BRIEF.record_sentences[0], text: "נקבע יעד ל-2026-12-30" }],
    suggestions: [{ ...BRIEF.suggestions[0], text: "לבדוק שוב ב-2027-01-05" }],
  };

  it("test_a_brief_in_the_chat_shows_no_iso_date", async () => {
    answer(reply({ patient_id: "patient-1", brief: DATED }));
    const screen = open();
    await send(screen, "תקציר לנועה");
    expect(screen.text()).toContain("נקבע יעד ל-30/12/2026");
    expect(screen.text()).toContain("לבדוק שוב ב-05/01/2027");
    expect(screen.text()).not.toMatch(/\d{4}-\d{2}-\d{2}/);
  });

  it("test_a_reply_shows_no_iso_date_and_the_therapists_own_text_stays_as_typed", async () => {
    answer(reply({ reply: "הפגישה ב-2026-12-30 בשעה 09:00" }));
    const screen = open();
    await send(screen, "מה יש ב-2026-12-30?");
    expect(messages(screen).map(textOf)).toEqual([
      expect.stringContaining("מה יש ב-2026-12-30?"),
      expect.stringContaining("הפגישה ב-30/12/2026 בשעה 09:00"),
    ]);
  });

  it("test_the_history_sent_to_the_server_keeps_the_original_date", async () => {
    answer(reply({ reply: "הפגישה ב-2026-12-30" }));
    const screen = open();
    await send(screen, "מתי?");
    await send(screen, "תודה");
    expect(sent().messages[1]).toEqual({ role: "assistant", content: "הפגישה ב-2026-12-30" });
  });
});

describe("next actions for the patients a reply is about", () => {
  const NOA = { patient_id: "patient-1", display_name: "נועה דמו" };
  const ITAI = { patient_id: "patient-2", display_name: "איתי דמו" };
  const anchors = (screen: Screen) => screen.nodes().filter((n) => n.type === "a" && !String(n.props.href).includes("#note-"));
  // The buttons are icons: they are found by their accessible name.
  const nameOf = (a: ReturnType<Screen["nodes"]>[number]) => String(a.props["aria-label"] ?? textOf(a));
  /** The page links and the brief buttons, in the order they are on the screen. */
  const controls = (screen: Screen) => screen.nodes().filter((n) => (n.type === "a" && !String(n.props.href).includes("#note-")) || /^הכנת תקציר ל/.test(String(n.props["aria-label"])));
  const shown = (screen: Screen) => controls(screen).map((a) => [nameOf(a), a.props.href, a.props.target]);
  const actions = (id: string, name: string) => [
    [`לדף של ${name}`, `/therapist/patients/${id}`, undefined],
    [`הכנת תקציר ל${name}`, undefined, undefined],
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

  it("offers each patient's page and a brief, in the same tab, in the order given", async () => {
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
    // One row: the name, then the two icon buttons right after it: the buttons have no visible text.
    expect(rows.map((row) => textOf(row))).toEqual(five.map((p) => p.display_name));
    for (const row of rows) {
      const [name, buttons] = row.children as ReturnType<Screen["nodes"]>;
      expect(hasClass(name, "patientName")).toBe(true);
      expect(hasClass(buttons, "patientActions")).toBe(true);
      expect(buttons.children).toHaveLength(2);
    }
    for (const a of controls(screen)) {
      expect(textOf(a)).toBe("");
      expect(a.props.title).toBe(a.props["aria-label"]); // the same words in the tooltip
      expect(within(a).some((n) => n.type === "svg" && n.props["aria-hidden"] === true)).toBe(true);
    }
    expect(controls(screen).map((a) => a.props["aria-label"])).toContain("לדף של מטופל5 דמו");
  });

  it("styles the rows with logical properties only", () => {
    const css = assistantCss();
    const block = css.slice(css.indexOf(".patientRow"), css.indexOf("/* The summary form"));
    expect(block).not.toMatch(/\b(left|right)\b/);
  });

  it("writes a brief only when the brief button is clicked, and leaves the patient page no request", async () => {
    const screen = await ask({ patients: [NOA] });
    const [page] = controls(screen);
    click(page);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    answer(BRIEF);
    screen.click("הכנת תקציר לנועה דמו");
    await vi.waitFor(() => expect(screen.text()).toContain("SENTENCE-ONE"));
    expect(fetchMock.mock.calls[1][0]).toBe("http://ai.test:8003/patients/patient-1/brief");
    expect(takeBriefRequest("patient-1")).toBeNull();
    expect(messages(screen)).toHaveLength(3); // the question, the reply, the brief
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
describe("a brief in the chat is only shown", () => {
  it("test_brief_shows_no_save_as_summary_button_and_no_form", async () => {
    answer(reply({ patient_id: "patient-1", brief: BRIEF }));
    const screen = open();
    await send(screen, "תקציר לנועה");
    expect(screen.text()).toContain("SENTENCE-ONE");
    expect(screen.text()).not.toContain(SAVE);
    expect(screen.nodes().some((n) => n.type === "form")).toBe(false);
    expect(screen.nodes().some((n) => String(n.props.href ?? "").includes("/new"))).toBe(false);
  });

  it("test_assistant_has_no_write_tools: the chat sends only role and content to ai-service", async () => {
    answer(reply({ patient_id: "patient-1", brief: BRIEF }));
    const screen = open();
    await send(screen, "תקציר לנועה");
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([AI]);
    // role and content of each message, and the id of the conversation: nothing else.
    expect(Object.keys(body())).toEqual(["messages", "session_id"]);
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

  // Named: ai-service says "database down" with its own Hebrew text in a 502 body. The screen shows its own
  // fixed message, never that body.
  it("shows its own fixed message when ai-service answers 502 with its database-down text", async () => {
    answer({ detail: DATABASE_DOWN_BODY }, 502);
    const screen = open();
    await send(screen, "שאלה");
    expect(alertText(screen)).toBe(FAILED);
    expect(screen.text()).not.toContain(DATABASE_DOWN_BODY);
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
  // Named: one compact row with the mark and the name as the h1; the notice appears once.
  it("test_header_of_an_empty_chat_has_the_mark_and_the_name_and_one_notice", async () => {
    const html = renderToStaticMarkup(<ConversationProvider owner={OWNER} checkTimeoutMs={1000}>{await Page()}</ConversationProvider>);
    expect(html).toContain("<h1>Togepy</h1>");
    expect(html).not.toContain("העוזר האישי של הקליניקה");
    expect(html).toContain('width="40"');
    expect(html).not.toContain(">השיחה לא נשמרת</p>"); // the empty chat says it in full instead
    expect(html.indexOf("<svg")).toBeLessThan(html.indexOf("<h1>"));
    expect(html).toContain("השיחה לא נשמרת: רענון הדף או יציאה מהמערכת מוחקים אותה.");
    expect(assistantCss()).toMatch(/\.notice \{[^}]*color: var\(--stone\);[^}]*font-size: var\(--text-sm\)/);
  });
});

describe("room for the conversation", () => {
  it("test_the_ready_questions_are_one_sideways_row_at_every_size", () => {
    const always = assistantCss().split("@container")[0];
    expect(always).toMatch(/\.chat \.questions \{[^}]*flex-wrap: nowrap;[^}]*overflow-x: auto;/);
    expect(always).toMatch(/\.chat \.questions > button \{[^}]*flex: none;/);
  });

  it("brings a chip reached by keyboard into view, and leaves a tapped one where it is", () => {
    const group = open().nodes().find((n) => n.props.role === "group")!;
    const moved = vi.fn();
    const focus = (keyboard: boolean) =>
      (group.props.onFocus as (event: unknown) => void)({ target: { matches: () => keyboard, scrollIntoView: moved } });
    focus(false);
    expect(moved).not.toHaveBeenCalled();
    focus(true);
    expect(moved).toHaveBeenCalledWith({ block: "nearest", inline: "nearest" });
  });

  it("says when the conversation is deleted in the empty state only", async () => {
    const full = "רענון הדף או יציאה מהמערכת מוחקים אותה";
    answer(reply());
    const screen = open();
    expect(screen.nodes().map(textOf).join()).toContain(full);
    await send(screen, "שאלה");
    expect(screen.nodes().filter((n) => n.type === "section").map(textOf).join()).not.toContain(full);
  });
});

describe("the notice appears once", () => {
  const texts = (screen: Screen) => screen.nodes().filter((n) => n.type === "p").map(textOf).filter((t) => t.startsWith("השיחה לא נשמרת"));
  it("in full in an empty chat, and only short once something was said", async () => {
    answer(reply());
    const screen = mount(
      <ConversationProvider owner={OWNER} checkTimeoutMs={1000}>
        <UnsavedNote />
        <AssistantChat maxMessages={12} owner={OWNER} />
      </ConversationProvider>,
    );
    expect(texts(screen)).toEqual(["השיחה לא נשמרת: רענון הדף או יציאה מהמערכת מוחקים אותה."]);
    await send(screen, "שאלה");
    expect(texts(screen)).toEqual(["השיחה לא נשמרת"]);
    expect(readFileSync(new URL("./ChatHeader.tsx", import.meta.url), "utf8")).toContain("<UnsavedNote />");
  });
});

describe("scrolling the chat window", () => {
  const box = (over: object = {}) => ({ scrollTop: 500, scrollHeight: 800, clientHeight: 300, clientWidth: 350, ...over });
  const scroller = (screen: Screen) => screen.nodes().find((n) => n.props.onScroll)!;
  const scrolled = (screen: Screen, target: object) => (scroller(screen).props.onScroll as (e: object) => void)({ currentTarget: target });
  const LATEST = "מעבר להודעה האחרונה";

  it("shows the arrow after a scroll up, and not for a scroll the window's new size caused", async () => {
    answer(reply());
    const screen = open();
    await send(screen, "שאלה");
    scrolled(screen, box());
    const smaller = box({ clientHeight: 150 });
    scrolled(screen, smaller);
    expect(screen.find(LATEST)).toBeUndefined();
    expect(smaller.scrollTop).toBe(800); // back to the end
    scrolled(screen, box({ clientHeight: 150, scrollTop: 100 }));
    expect(screen.find(LATEST)).toBeDefined();
  });

  it("keeps what is positioned inside the window from stretching the page", () => {
    expect(assistantCss()).toMatch(/\.scroller \{[^}]*position: relative;/);
  });

  it("keeps the arrow out of the window, beside the ready questions, so it covers nothing", async () => {
    answer(reply());
    const screen = open();
    await send(screen, "שאלה");
    scrolled(screen, box());
    scrolled(screen, box({ scrollTop: 0 }));
    const tray = screen.nodes().find((n) => String(n.props.className).includes("tray"))!;
    expect(within(tray).some((n) => n.props["aria-label"] === LATEST)).toBe(true);
    expect(assistantCss()).not.toMatch(/\.latest \{[^}]*position: absolute/);
  });

  it("lets a mouse wheel move the ready questions sideways, only when they overflow", () => {
    const group = () => open().nodes().find((n) => n.props.role === "group")!;
    const wheel = (row: object) => (group().props.onWheel as (e: object) => void)({ currentTarget: row, deltaY: 100, deltaMode: 0 });
    const wide = { scrollWidth: 600, clientWidth: 300, scrollLeft: 0 };
    wheel(wide);
    expect(wide.scrollLeft).toBe(-100); // right to left: further along is negative
    const fits = { scrollWidth: 300, clientWidth: 300, scrollLeft: 0 };
    wheel(fits);
    expect(fits.scrollLeft).toBe(0);
    expect(assistantCss()).toMatch(/@media \(hover: none\) and \(pointer: coarse\) \{[^@]*scrollbar-width: none;/);
  });

  it("gives a brief the Togepy mark, also after another answer", async () => {
    answer(reply({ patients: [{ patient_id: "patient-1", display_name: "נועה דמו" }] }));
    const screen = open();
    await send(screen, "מי הבא?");
    answer(BRIEF);
    screen.click("הכנת תקציר לנועה דמו");
    await vi.waitFor(() => expect(messages(screen)).toHaveLength(3));
    const brief = messages(screen).at(-1)!;
    expect(within(brief).some((n) => String(n.props.className).includes("markSpace"))).toBe(false);
    expect(within(brief).some((n) => n.type === "svg" && n.props.width === 40)).toBe(true);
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

  it("test_R1_patient_icon_buttons_are_twenty_percent_smaller_than_the_44px_tap_size", () => {
    const css = assistantCss();
    const block = css.slice(css.indexOf(".miniAction"), css.indexOf("/* The summary form"));
    expect(block).toContain("--icon-button: 2.2rem");
    expect(block).toContain("min-block-size: var(--icon-button)");
    expect(block).toContain("min-inline-size: var(--icon-button)");
    expect(2.2 * 16).toBeCloseTo(44 * 0.8, 1);
  });

  it("test_R1_patient_name_and_icons_share_one_row", () => {
    const css = assistantCss();
    const row = css.match(/\.patientRow\s*\{[^}]*\}/)![0];
    expect(row).toContain("display: flex");
    expect(row).toContain("flex-wrap: nowrap");
    expect(row).not.toContain("flex-direction: column");
    expect(css.match(/\.patientActions\s*\{[^}]*\}/)![0]).not.toContain("flex-wrap: wrap");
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
    expect(text).not.toContain(SAVE); // the brief is only shown: nothing saves it as a summary
    for (const name of ["לדף המטופל/ת", "לדף של יוסי", "הכנת תקציר ליוסי"]) {
      expect(inside.some((n) => (n.type === "a" || n.type === "button") && (textOf(n) === name || n.props["aria-label"]?.toString().startsWith(name)))).toBe(true);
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
  // Named: a hidden label and an icon-only send button.
  it("test_composer_has_a_hidden_label_and_an_icon_only_send_button", () => {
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
    expect(composer).toMatch(/\.actions \{[^}]*display: flex[^}]*justify-content: flex-start/);
    expect(composer).toMatch(/\.area \{[^}]*inline-size: 100%[^}]*max-block-size/); // about five rows, then it scrolls
  });

  it("draws send as an up arrow, which no reading direction flips", () => {
    expect(readFileSync(new URL("../../../components/SendButton.tsx", import.meta.url), "utf8")).toContain('d="M12 19V5M5 12l7-7 7 7"');
    expect(sendCss()).not.toContain("scaleX");
  });

  it("turns the send button off while waiting, with no spinner in it", async () => {
    let respond!: (response: Response) => void;
    fetchMock.mockImplementation(() => new Promise<Response>((resolve) => (respond = resolve)));
    const screen = open();
    expect(within(screen.find(SEND)!).some((n) => n.type === "i")).toBe(false);
    type(screen, "שאלה");
    screen.click(SEND);
    expect(within(screen.find(SEND)!).some((n) => n.type === "i")).toBe(false);
    expect(screen.find(SEND)!.props.disabled).toBe(true);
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

  it("test_chat_composer_is_a_full_width_field_then_the_send_and_mic_row", () => {
    const screen = supported();
    const box = screen.nodes().find((n) => hasClass(n, "compose"))!;
    const parts = box.children.filter((c): c is ReturnType<Screen["nodes"]>[number] => typeof c !== "string");
    expect(parts.map((part) => part.type)).toEqual(["textarea", "div"]);
    expect(parts[1].children.map((c) => (typeof c === "string" ? c : c.props["aria-label"]))).toEqual([SEND, MIC]);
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
    // A tap right after the check is ignored (Composer.test): this one comes after the words were read.
    const later = Date.now() + 600;
    const clock = vi.spyOn(Date, "now").mockReturnValue(later);
    screen.click(SEND);
    clock.mockRestore();
    await done(screen);
    expect(sent().messages).toEqual([{ role: "user", content: "שלום עולם" }]);
  });

  it("test_chat_dictated_question_gets_a_question_mark_and_typed_text_does_not", () => {
    const screen = supported();
    type(screen, "מה קרה");
    expect(input(screen).props.value).toBe("מה קרה");
    type(screen, "");
    screen.click(MIC);
    FakeRecognition.last().say("מתי הפגישה הבאה");
    screen.click(FINISH);
    expect(input(screen).props.value).toBe("מתי הפגישה הבאה?");
    expect(fetchMock).not.toHaveBeenCalled(); // dictation never sends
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
describe("the conversation id", () => {
  it("test_the_conversation_id_goes_with_each_message_and_is_the_same", async () => {
    answer(reply());
    const screen = open();
    await send(screen, "ראשונה");
    await send(screen, "שנייה");
    const [first, second] = [body(0).session_id, body(1).session_id];
    expect(first).toMatch(/^[0-9A-Za-z_-]{8,64}$/);
    expect(second).toBe(first);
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

  it("test_the_message_action_sends_no_conversation_id_it_does_not_trust", async () => {
    answer(reply());
    await sendMessageAction([{ role: "user", content: "שאלה" }], "../bad");
    expect(body().session_id).toBeUndefined();
  });
});

describe("Togepy saves no summary", () => {
  it("test_a_reply_never_shows_a_proposal_card_or_a_save_button_even_if_an_old_service_sends_one", async () => {
    const proposal = { proposal_id: "0b6c1d4e-8f3a-4c2b-9d7e-1a2b3c4d5e6f", card_text: "CARD-TEXT", action: "save_summary" };
    answer(reply({ reply: "ההצעה מוצגת בכרטיס.", proposal }));
    const screen = open();
    await send(screen, "צור סיכום לדנה");
    expect(screen.text()).not.toContain("CARD-TEXT");
    for (const label of ["שמירה", "ביטול", SAVE]) expect(screen.find(label)).toBeUndefined();
  });

  it("test_no_browser_code_calls_a_confirm_or_cancel_route", () => {
    for (const name of ["./actions.ts", "./AssistantChat.tsx", "../../../lib/api/ai.ts", "../../../lib/assistant.ts"]) {
      const source = readFileSync(new URL(name, import.meta.url), "utf8");
      expect(source).not.toMatch(/assistant\/actions|confirmAssistantAction|cancelAssistantAction|ProposalCard|PROPOSAL_MESSAGES/);
    }
  });
});

describe("links for meetings without a summary", () => {
  const ITEMS = [
    { patient_name: "דנה דמיונית", when: "יום שני, 07.12, 09:00", patient_id: "patient-1", slot_id: "2026-12-07T07:00:00Z" },
    { patient_name: "יואב דמיוני", when: "יום שלישי, 08.12, 10:00", patient_id: "patient-2", slot_id: "2026-12-08T08:00:00Z" },
  ];
  const writeLinks = (screen: Screen) => screen.nodes().filter((n) => n.type === "a" && textOf(n) === "כתוב סיכום");

  it("test_links_open_the_new_summary_page_of_each_meeting_in_the_same_tab", async () => {
    answer(reply({ missing_summaries: ITEMS }));
    const screen = open();
    await send(screen, "כמה פגישות בלי סיכום?");
    expect(writeLinks(screen).map((a) => [a.props.href, a.props.target, a.props.prefetch, a.props["aria-label"]])).toEqual([
      ["/therapist/patients/patient-1/new?appointment=2026-12-07T07%3A00%3A00Z", undefined, false, "כתוב סיכום לדנה דמיונית, יום שני, 07.12, 09:00"],
      ["/therapist/patients/patient-2/new?appointment=2026-12-08T08%3A00%3A00Z", undefined, false, "כתוב סיכום ליואב דמיוני, יום שלישי, 08.12, 10:00"],
    ]);
    // A link, not a chat message: nothing more is sent, and there is no "write a summary" button.
    expect(screen.nodes().filter((n) => n.type === "button" && textOf(n) === "כתוב סיכום")).toEqual([]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("test_the_redirect_reply_is_shown_as_text_and_the_links_come_only_from_the_ids", async () => {
    const redirect = "אני יכול לכתוב רק תקציר לפני פגישה, על סמך הסיכומים הקיימים. סיכום פגישה נכתב על ידך (או נוצר מהקלטה). כדי ליצור סיכום, היכנס/י לדף המטופל/ת:";
    answer(reply({ reply: `${redirect} /therapist/patients/patient-9/new?appointment=2020-01-01T00:00:00Z`, missing_summaries: [ITEMS[0]] }));
    const screen = open();
    await send(screen, "תכתוב סיכום לדנה");
    expect(writeLinks(screen).map((a) => a.props.href)).toEqual(["/therapist/patients/patient-1/new?appointment=2026-12-07T07%3A00%3A00Z"]);
    // Text in the reply is never a link.
    expect(screen.nodes().some((n) => n.type === "a" && String(n.props.href).includes("patient-9"))).toBe(false);
  });

  it("test_a_reply_without_the_field_or_with_the_model_text_alone_shows_no_summary_link", async () => {
    answer(reply({ reply: "יש פגישה ללא סיכום עם דנה דמיונית." }));
    const screen = open();
    await send(screen, "כמה פגישות בלי סיכום?");
    expect(writeLinks(screen)).toEqual([]);
  });

  it.each([
    ["a patient id that could change the link", { patient_id: "../x" }],
    ["a slot id that is not a UTC slot", { slot_id: "2026-12-07" }],
    ["a slot id with a path in it", { slot_id: "2026-12-07T07:00:00Z/../x" }],
  ])("test_an_item_with_%s_is_dropped_and_the_others_stay", async (_, bad) => {
    answer(reply({ missing_summaries: [{ ...ITEMS[0], ...bad }, ITEMS[1]] }));
    const screen = open();
    await send(screen, "כמה פגישות בלי סיכום?");
    expect(writeLinks(screen).map((a) => a.props.href)).toEqual(["/therapist/patients/patient-2/new?appointment=2026-12-08T08%3A00%3A00Z"]);
  });

  it("test_the_service_field_is_checked_and_capped_at_ten", async () => {
    const many = Array.from({ length: 11 }, (_, i) => ({ ...ITEMS[0], patient_name: `מטופל ${i}` }));
    answer(reply({ missing_summaries: many }));
    const screen = open();
    type(screen, "סיכום?");
    screen.click(SEND);
    await done(screen);
    expect(alertText(screen)).toBe(FAILED);
  });

  it("test_the_link_component_keeps_no_chat_message_code", () => {
    const source = readFileSync(new URL("../../../components/MissingSummaries.tsx", import.meta.url), "utf8");
    expect(source).not.toMatch(/onAsk|busy|pending|WRITING_SUMMARY_LABEL|summaryRequestMessage|useState/);
    expect(readFileSync(new URL("./AssistantChat.tsx", import.meta.url), "utf8")).not.toMatch(/askForSummary|scrollIntoView\(\{ block: "end"/);
  });
});

describe("the chat styles", () => {
  it("test_the_chat_icons_and_buttons_are_smaller", async () => {
    const { ICON_SIZE } = await import("../../../components/ChatIcons");
    expect(ICON_SIZE).toBeCloseTo(22 * 0.85 * 0.8, 1);
    const css = readFileSync(new URL("./assistant.module.css", import.meta.url), "utf8");
    const mini = css.match(/\.miniAction\s*\{[^}]*\}/)![0];
    expect(mini).toContain("min-block-size: var(--icon-button)");
    expect(mini).toContain("min-inline-size: var(--icon-button)");
    expect(readFileSync(new URL("../../../app/globals.css", import.meta.url), "utf8")).toMatch(/--tap:\s*2\.75rem/); // 44px, over the 40px floor
  });

  it("the chat and link styles use logical properties only", () => {
    for (const name of ["./assistant.module.css", "../../../components/MissingSummaries.module.css"]) {
      const css = readFileSync(new URL(name, import.meta.url), "utf8");
      expect(css).not.toMatch(/(^|[\s;{])(left|right|margin-left|margin-right|padding-left|padding-right)\s*:/m);
    }
  });
});

describe("a conversation that outlives the screen", () => {
  const NOA = { patient_id: "patient-1", display_name: "נועה דמו" };
  const BRIEF_BUTTON = "הכנת תקציר לנועה דמו";
  const NEW_CHAT = "שיחה חדשה";
  const withPatient = async () => {
    answer(reply({ patients: [NOA] }));
    const screen = open();
    await send(screen, "מי הבא?");
    return screen;
  };

  it("test_no_link_in_an_answer_opens_a_new_tab", async () => {
    answer(
      reply({
        patient_id: "patient-1",
        brief: BRIEF,
        patients: [NOA, { patient_id: "patient-2", display_name: "איתי דמו" }],
        missing_summaries: [{ patient_name: "נועה דמו", when: "יום ב", patient_id: "patient-1", slot_id: "2026-12-07T07:00:00Z" }],
      }),
    );
    const screen = open();
    await send(screen, "סיכום ותקציר");
    const links = screen.nodes().filter((n) => n.type === "a");
    expect(links.length).toBeGreaterThanOrEqual(5);
    expect(links.filter((a) => a.props.target || a.props.prefetch !== false)).toEqual([]);
  });

  it("test_new_chat_looks_like_a_secondary_button_not_a_link", async () => {
    const screen = await withPatient();
    const classes = String(screen.find(NEW_CHAT)!.props.className);
    expect(classes).toMatch(/secondary/);
    expect(classes).not.toMatch(/quiet/);
  });

  it("test_the_room_of_a_missing_mark_is_as_wide_as_the_mark", () => {
    expect(readFileSync(new URL("./assistant.module.css", import.meta.url), "utf8")).toMatch(/\.markSpace \{[^}]*inline-size: 40px;/);
  });

  it("test_only_the_newest_reply_blinks", async () => {
    answer(reply());
    const screen = open();
    await send(screen, "ראשונה");
    await send(screen, "שנייה");
    const blinking = messages(screen)
      .filter((m) => m.props["data-role"] === "assistant")
      .map((m) => within(m).some((n) => n.type === "svg" && /blink/.test(String(n.props.className))));
    expect(blinking).toEqual([false, true]);
  });

  it("test_ready_questions_stay_visible_in_a_chat_with_messages", async () => {
    answer(reply());
    const screen = open();
    await send(screen, "שאלה");
    for (const question of READY_QUESTIONS) expect(screen.find(question)).toBeDefined();
  });

  it("offers a new chat only once there is something to clear, and it clears", async () => {
    answer(reply());
    const screen = open();
    expect(screen.find(NEW_CHAT)).toBeUndefined();
    await send(screen, "שאלה");
    screen.click(NEW_CHAT);
    expect(messages(screen)).toEqual([]);
    expect(screen.find(NEW_CHAT)).toBeUndefined();
  });

  it("test_another_therapist_on_the_screen_sees_an_empty_conversation", async () => {
    answer(reply());
    // One provider all along: what is held in it has to go, not only what a new one would not have.
    let owner = OWNER;
    const Chat = () => <AssistantChat maxMessages={12} owner={owner} />;
    const screen = mount(
      <ConversationProvider owner={OWNER} checkTimeoutMs={1000}>
        <Chat />
      </ConversationProvider>,
    );
    await send(screen, "שאלה");
    type(screen, "טיוטה");
    expect(messages(screen)).toHaveLength(2);
    owner = "therapist-other";
    expect(messages(screen)).toEqual([]);
    expect(input(screen).props.value).toBe("");
  });

  it("test_leaving_the_therapist_layout_closes_the_conversation_and_strict_mode_does_not", async () => {
    answer(reply());
    const screen = open();
    screen.nodes();
    flushEffects();
    strictRemount();
    await Promise.resolve();
    await send(screen, "שאלה");
    expect(messages(screen)).toHaveLength(2); // still open
    unmount();
    await Promise.resolve();
    expect(messages(screen)).toEqual([]);
    type(screen, "עוד");
    screen.click(SEND);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("test_the_layout_gives_each_therapist_a_provider_of_their_own", async () => {
    const { default: Layout } = await import("../layout");
    const first = await Layout({ children: null });
    token = signToken({ role: "therapist", therapistId: "therapist-other", displayName: "אחר" }, TEST_TOKEN_SETTINGS);
    const second = await Layout({ children: null });
    expect([first, second].map((e) => [e.type, e.key, (e.props as { owner: string }).owner])).toEqual([
      [ConversationProvider, OWNER, OWNER],
      [ConversationProvider, "therapist-other", "therapist-other"],
    ]);
  });

  it.each([
    ["answers 500", async () => new Response(null, { status: 500 })],
    ["never answers", (_: string, init: RequestInit) => new Promise<Response>((_yes, no) => init.signal?.addEventListener("abort", () => no(init.signal!.reason)))],
  ])("test_a_session_check_that_%s_is_not_a_logout_and_frees_the_lock", async (_, check) => {
    const replace = vi.fn();
    vi.stubGlobal("window", { location: { replace, pathname: "/therapist/assistant" } });
    sessionMock.mockImplementation(check);
    cookies.mockImplementationOnce(async () => {
      throw new Error("An unexpected response was received from the server.");
    });
    const screen = mount(
      <ConversationProvider owner={OWNER} checkTimeoutMs={30}>
        <NewChatButton />
        <AssistantChat maxMessages={12} owner={OWNER} />
      </ConversationProvider>,
    );
    await send(screen, "שאלה");
    expect(sessionMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(replace).not.toHaveBeenCalled();
    expect(alertText(screen)).toBe(FAILED);
    expect(input(screen).props.value).toBe("שאלה");
    expect(screen.find(SEND)!.props.disabled).toBeFalsy();
  });

  // The real action, session route and screen: only the AI service is fake, and it answers late.
  it("test_a_late_answer_never_reaches_the_screen_after_another_therapist_logged_in", async () => {
    const screen = open();
    const replace = vi.fn();
    vi.stubGlobal("window", { location: { replace, pathname: "/therapist/assistant" } });
    let respond!: (response: Response) => void;
    fetchMock.mockImplementation(() => new Promise<Response>((resolve) => (respond = resolve)));
    type(screen, "שאלה של א");
    screen.click(SEND);
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    token = signToken({ role: "therapist", therapistId: "therapist-other", displayName: "אחר" }, TEST_TOKEN_SETTINGS);
    respond(jsonResponse(reply()));
    await done(screen);
    expect(screen.text()).not.toContain("REPLY-ONE");
    expect(messages(screen)).toEqual([]);
    expect(alertText(screen)).toBe(ASSISTANT_MESSAGES.switched);
    expect(replace).toHaveBeenCalledWith("/therapist/assistant");
  });

  // The page can be rendered again for another therapist without a full load: a key of their own drops what
  // the old screen still runs (dictation), so its text cannot land in the next therapist's draft.
  it("test_the_page_gives_each_therapist_a_chat_screen_of_their_own", async () => {
    const keyOf = async () => (await Page()).props.children.find((child: { type: unknown }) => child.type === AssistantChat).key;
    expect(await keyOf()).toBe(OWNER);
    token = signToken({ role: "therapist", therapistId: "therapist-other", displayName: "אחר" }, TEST_TOKEN_SETTINGS);
    expect(await keyOf()).toBe("therapist-other");
  });

  it("test_an_expired_session_goes_from_the_chat_to_login", async () => {
    const screen = await withPatient();
    const replace = vi.fn();
    vi.stubGlobal("window", { location: { replace, pathname: "/therapist/assistant" } });
    answer({}, 401);
    type(screen, "עוד");
    screen.click(SEND);
    await vi.waitFor(() => expect(replace).toHaveBeenCalledWith("/login"));
    expect(messages(screen)).toEqual([]);
  });

  it("sends nothing for a therapist who is not the conversation's", async () => {
    expect(await sendMessageAction([{ role: "user", content: "שאלה" }], undefined, "therapist-other")).toEqual({ ok: false, changed: true, owner: OWNER });
    expect(await createChatBriefAction("patient-1", "therapist-other")).toEqual({ ok: false, changed: true, owner: OWNER });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    ["message", (screen: Screen) => (type(screen, "עוד"), screen.click(SEND))],
    ["brief", (screen: Screen) => screen.click(BRIEF_BUTTON)],
  ])("test_new_chat_is_disabled_while_a_%s_is_pending", async (_, start) => {
    const screen = await withPatient();
    expect(screen.find(NEW_CHAT)!.props.disabled).toBeFalsy();
    let respond!: (response: Response) => void;
    fetchMock.mockImplementation(() => new Promise<Response>((resolve) => (respond = resolve)));
    start(screen);
    expect(screen.find(NEW_CHAT)!.props.disabled).toBe(true);
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    respond(jsonResponse(reply()));
    await vi.waitFor(() => expect(screen.find(NEW_CHAT)!.props.disabled).toBeFalsy());
  });

  it("test_a_logout_in_another_tab_removes_the_conversation_at_the_next_message_and_loads_login", async () => {
    const screen = await withPatient();
    const replace = vi.fn();
    vi.stubGlobal("window", { location: { replace, pathname: "/therapist/assistant" } });
    token = "";
    // As in the app: the proxy turns the action away, and the session route says why.
    cookies.mockImplementationOnce(async () => {
      throw new Error("An unexpected response was received from the server.");
    });
    type(screen, "עוד שאלה");
    screen.click(SEND);
    await vi.waitFor(() => expect(replace).toHaveBeenCalledWith("/login"));
    expect(messages(screen)).toEqual([]);
    expect(input(screen).props.value).toBe("");
    expect(sessionMock).toHaveBeenCalled();
  });

  it("asks for a brief once for repeated clicks, with dots and the other buttons off", async () => {
    const screen = await withPatient();
    let respond!: (response: Response) => void;
    fetchMock.mockImplementation(() => new Promise<Response>((resolve) => (respond = resolve)));
    const onClick = screen.find(BRIEF_BUTTON)!.props.onClick as () => void;
    onClick();
    onClick();
    expect(screen.find(BRIEF_BUTTON)!.props.disabled).toBe(true);
    expect(statusText(screen)).toBe("העוזר חושב");
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    respond(jsonResponse(BRIEF));
    await vi.waitFor(() => expect(screen.find(BRIEF_BUTTON)?.props.disabled ?? false).toBe(false));
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(screen.find(SAVE)).toBeUndefined();
  });

  it.each([502, 504])("shows the chat's own message when the brief fails with %i, never a refresh request", async (status) => {
    const screen = await withPatient();
    type(screen, "טיוטה");
    answer({}, status);
    screen.click(BRIEF_BUTTON);
    await vi.waitFor(() => expect(alertText(screen)).toBe(FAILED));
    expect(alertText(screen)).not.toContain("רעננו");
    expect(messages(screen)).toHaveLength(2);
    expect(input(screen).props.value).toBe("טיוטה");
  });

  it("shows the existing text for a patient without enough information", async () => {
    const screen = await withPatient();
    answer({ ...BRIEF, status: "not_enough_information", record_sentences: [], suggestions: [] });
    screen.click(BRIEF_BUTTON);
    await vi.waitFor(() => expect(screen.text()).toContain("אין מספיק מידע ברשומות"));
  });

});
