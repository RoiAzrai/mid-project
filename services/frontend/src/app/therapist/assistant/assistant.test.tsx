// The therapist assistant. The real page, chat and action run; only fetch is fake.
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { READY_QUESTIONS } from "../../../lib/ready-questions";
import { takeBriefRequest } from "../../../lib/reminder";
import { signToken } from "../../../lib/tokens";
import { jsonResponse, Redirect, TEST_ENV, TEST_TOKEN_SETTINGS } from "../../../test/env";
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
const SAVED = "הסיכום נשמר בדף המטופל/ת, מסומן \"נוצר מתקציר\". הוא פרטי עד שתשתפו אותו.";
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
const sent = (call = fetchMock.mock.calls.length - 1) =>
  JSON.parse(fetchMock.mock.calls[call][1].body) as { messages: { role: string; content: string }[] };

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
    // The spinner is decoration only (the row arrows are svg, also hidden).
    expect(screen.nodes().filter((n) => n.type !== "svg" && n.props["aria-hidden"] === "true")).toHaveLength(1);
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

describe("the ready questions on the assistant screen", () => {
  it("lists them in one card, one full-width row each, with a left-pointing arrow and 24px of room under send", () => {
    const css = readFileSync(new URL("../../../components/ReadyQuestions.module.css", import.meta.url), "utf8");
    expect(css).toMatch(/\.list \{[^}]*margin-block-start: var\(--s5\)/); // --s5 is 24px
    expect(css).toMatch(/\.list \.row \+ \.row \{[^}]*border-block-start: 1px solid/);
    expect(css).not.toMatch(/\b(left|right)\b/);
  });

  const group = (screen: Screen) => screen.nodes().find((n) => n.props.role === "group" && n.props["aria-label"] === "שאלות מוכנות")!;
  const buttons = (screen: Screen) => READY_QUESTIONS.map((question) => screen.find(question)!);

  it("shows the four questions below the input, before and after an answer", async () => {
    answer(reply());
    const screen = open();
    const isBelowTheInput = () => {
      const types = screen.nodes();
      expect(group(screen).children.map(textOf)).toEqual(READY_QUESTIONS);
      expect(types.findIndex((n) => n.props.role === "group")).toBeGreaterThan(types.findIndex((n) => n.type === "textarea"));
    };
    isBelowTheInput();
    await send(screen, "שאלה");
    isBelowTheInput();
  });

  it.each(READY_QUESTIONS)("sends %s in the current conversation", async (question) => {
    answer(reply());
    const screen = open();
    await send(screen, "ראשונה");
    screen.click(question);
    await done(screen);
    expect(sent().messages.map((m) => m.content)).toEqual(["ראשונה", "REPLY-ONE", question]);
    expect(messages(screen)).toHaveLength(4);
  });

  it("disables them while waiting and sends one request for a double click", async () => {
    let respond!: (response: Response) => void;
    fetchMock.mockImplementation(() => new Promise<Response>((resolve) => (respond = resolve)));
    const screen = open();
    const onClick = screen.find(READY_QUESTIONS[0])!.props.onClick as () => void;
    onClick();
    onClick(); // a second click before the screen renders again
    expect(buttons(screen).map((b) => b.props.disabled)).toEqual([true, true, true, true]);
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
    respond(jsonResponse(reply()));
    await done(screen);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(buttons(screen).map((b) => b.props.disabled)).toEqual([false, false, false, false]);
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
  ])("after a failure, %s", async (_, draft, left) => {
    answer({}, 502);
    const screen = open();
    type(screen, draft);
    screen.click(READY_QUESTIONS[0]);
    await done(screen);
    expect(alertText(screen)).toBe(FAILED);
    expect(input(screen).props.value).toBe(left);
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

  it("keeps the send button and shows the hint with the key names as code", () => {
    const screen = open();
    expect(screen.find(SEND)).toBeDefined();
    const hint = screen.nodes().find((n) => n.props.id === "assistant-hint")!;
    expect(textOf(hint)).toBe("Enter לשליחה, Shift+Enter לשורה חדשה");
    expect(screen.nodes().filter((n) => n.type === "code").map(textOf)).toEqual(["Enter", "Shift+Enter"]);
    expect(input(screen).props["aria-describedby"]).toBe("assistant-hint");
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
  const PREPARE = "הכנת תקציר";
  const anchors = (screen: Screen) => screen.nodes().filter((n) => n.type === "a" && !String(n.props.href).includes("#note-"));
  const shown = (screen: Screen) => anchors(screen).map((a) => [textOf(a), a.props.href, a.props.target, a.props.rel]);
  const actions = (id: string, name: string) => [
    [`לדף של ${name}`, `/therapist/patients/${id}`, "_blank", "noopener"],
    [PREPARE, `/therapist/patients/${id}`, "_blank", "noopener"],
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
    expect(shown(screen).map(([text]) => text)).toEqual(["לדף המטופל/ת", "לדף של איתי דמו", PREPARE]);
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
    expect(Object.keys(JSON.parse(toAi[0][1].body))).toEqual(["messages"]);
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
