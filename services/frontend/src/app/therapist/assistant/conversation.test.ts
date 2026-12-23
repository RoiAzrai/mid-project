// The conversation that outlives the chat screen: its lock and what may be written into it. No React.
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ASSISTANT_MESSAGES, type AssistantAnswer } from "../../../lib/assistant";
import type { BriefView } from "../../../lib/brief";
import { reloadHeld } from "../../../lib/version-reload";
import { createConversation, isNearEnd, newestPosition } from "./conversation";

const answer = (reply: string): AssistantAnswer => ({ reply, patientId: null, brief: null, handbookSources: [], patients: [], missingSummaries: [] });
const BRIEF: BriefView = { enough: true, generatedAt: "2026-12-08T07:30:00Z", day: "8 בדצמבר 2026", time: "09:30", sentences: [], suggestions: [] };

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

class Redirect extends Error {}

// A test may leave a request pending: closing lets its hold on the reload go.
const made: ReturnType<typeof createConversation>[] = [];
afterEach(() => made.splice(0).forEach((chat) => chat.close()));

function setup() {
  const sends: ReturnType<typeof deferred<any>>[] = [];
  const briefs: ReturnType<typeof deferred<any>>[] = [];
  const send = vi.fn((..._args: unknown[]) => {
    sends.push(deferred<any>());
    return sends[sends.length - 1].promise;
  });
  const brief = vi.fn((..._args: unknown[]) => {
    briefs.push(deferred<any>());
    return briefs[briefs.length - 1].promise;
  });
  const onRedirect = vi.fn();
  const rethrow = (error: unknown) => {
    if (error instanceof Redirect) throw error;
  };
  const signedOut = vi.fn(async () => false);
  const leave = vi.fn();
  const chat = createConversation({ owner: "therapist-a", send, brief, rethrow, onRedirect, signedOut, leave });
  made.push(chat);
  return { chat, send, brief, sends, briefs, onRedirect, signedOut, leave };
}
const reply = async (d: { resolve: (v: unknown) => void }, text: string) => {
  d.resolve({ ok: true, answer: answer(text) });
  await tick();
};
const contents = (chat: ReturnType<typeof createConversation>) => chat.getState().turns.map((turn) => turn.content);
const empty = { turns: [], draft: "", waiting: false, error: null };

describe("a message", () => {
  it("adds the question, then the answer, and tells its listeners", async () => {
    const { chat, send, sends } = setup();
    const listener = vi.fn();
    chat.subscribe(listener);
    chat.send("שאלה", 12);
    expect(chat.getState().waiting).toBe(true);
    await reply(sends[0], "תשובה");
    expect(contents(chat)).toEqual(["שאלה", "תשובה"]);
    expect(chat.getState().waiting).toBe(false);
    expect(send.mock.calls[0][2]).toBe("therapist-a");
    expect(listener).toHaveBeenCalled();
  });

  it("test_an_answer_arrives_with_no_screen_listening_and_is_kept", async () => {
    const { chat, sends } = setup();
    const leave = chat.subscribe(vi.fn());
    chat.send("שאלה", 12);
    leave();
    await reply(sends[0], "תשובה");
    expect(contents(chat)).toEqual(["שאלה", "תשובה"]);
  });

  it("keeps the draft and the scroll position between visits", () => {
    const { chat } = setup();
    chat.setDraft("טיוטה");
    chat.saveScroll({ top: 120, atEnd: false });
    expect(chat.getState().draft).toBe("טיוטה");
    expect(chat.scroll()).toEqual({ top: 120, atEnd: false });
  });

  it("goes to the end when the therapist sends, wherever they had scrolled", () => {
    const { chat } = setup();
    chat.saveScroll({ top: 0, atEnd: false });
    chat.send("שאלה", 12);
    expect(chat.scroll().atEnd).toBe(true);
  });

  it("takes a failed message back into the draft", async () => {
    const { chat, sends } = setup();
    chat.send("שאלה", 12);
    sends[0].resolve({ ok: false, message: "שגיאה" });
    await tick();
    expect(chat.getState()).toEqual({ turns: [], draft: "שאלה", waiting: false, error: "שגיאה" });
  });
});

describe("one lock for messages and briefs", () => {
  it("test_a_brief_cannot_start_while_a_message_is_pending", () => {
    const { chat, brief } = setup();
    chat.send("שאלה", 12);
    chat.brief("patient-1", "נועה");
    expect(brief).not.toHaveBeenCalled();
  });

  it("test_a_message_cannot_start_while_a_brief_is_pending_and_repeated_clicks_make_one_request", () => {
    const { chat, send, brief } = setup();
    chat.brief("patient-1", "נועה");
    chat.brief("patient-1", "נועה");
    chat.send("שאלה", 12);
    expect(brief).toHaveBeenCalledTimes(1);
    expect(brief.mock.calls[0]).toEqual(["patient-1", "therapist-a"]);
    expect(send).not.toHaveBeenCalled();
  });

  it("test_a_home_question_while_pending_goes_into_the_draft_and_survives_a_failure", async () => {
    const { chat, send, sends } = setup();
    chat.send("ראשונה", 12);
    chat.ask("מהבית", 12);
    expect(send).toHaveBeenCalledTimes(1);
    expect(chat.getState().draft).toBe("מהבית");
    sends[0].resolve({ ok: false, message: "שגיאה" });
    await tick();
    expect(chat.getState().draft).toBe("ראשונה מהבית");
  });

  it("test_a_home_question_continues_the_conversation_and_leaves_the_draft", async () => {
    const { chat, send, sends } = setup();
    chat.send("ראשונה", 12);
    await reply(sends[0], "תשובה");
    chat.setDraft("טיוטה");
    chat.ask("מהבית", 12);
    expect(chat.getState().draft).toBe("טיוטה");
    expect((send.mock.calls[1][0] as { content: string }[]).map((m) => m.content)).toEqual(["ראשונה", "תשובה", "מהבית"]);
    sends[1].resolve({ ok: false, message: "שגיאה" });
    await tick();
    expect(chat.getState().draft).toBe("טיוטה מהבית");
    expect(contents(chat)).toEqual(["ראשונה", "תשובה"]);
  });
});

describe("a brief asked for inside the chat", () => {
  it("is an assistant message with the brief and the patient id it was asked with", async () => {
    const { chat, briefs } = setup();
    chat.brief("patient-1", "נועה");
    expect(chat.getState().waiting).toBe(true);
    briefs[0].resolve({ ok: true, brief: BRIEF });
    await tick();
    const [turn] = chat.getState().turns;
    expect(turn.role).toBe("assistant");
    expect(turn.content).toContain("נועה");
    expect(turn.answer).toMatchObject({ patientId: "patient-1", brief: BRIEF });
    expect(chat.getState().waiting).toBe(false);
  });

  it.each([
    ["a refusal", (d: ReturnType<typeof deferred<any>>) => d.resolve({ ok: false, message: ASSISTANT_MESSAGES.failed })],
    ["a lost request", (d: ReturnType<typeof deferred<any>>) => d.reject(new Error("network"))],
  ])("keeps the conversation and the draft after %s, and does not retry", async (_, fail) => {
    const { chat, brief, sends, briefs } = setup();
    chat.send("שאלה", 12);
    await reply(sends[0], "תשובה");
    chat.setDraft("טיוטה");
    chat.brief("patient-1", "נועה");
    fail(briefs[0]);
    await tick();
    expect(contents(chat)).toEqual(["שאלה", "תשובה"]);
    expect(chat.getState()).toMatchObject({ draft: "טיוטה", waiting: false, error: ASSISTANT_MESSAGES.failed });
    expect(brief).toHaveBeenCalledTimes(1);
  });
});

describe("clearing", () => {
  it("test_a_late_answer_after_logout_is_ignored", async () => {
    const { chat, sends, send, onRedirect } = setup();
    chat.send("שאלה", 12);
    chat.close(); // the therapist layout is gone: logout, or an expired session
    expect(chat.getState()).toEqual(empty);
    await reply(sends[0], "תשובה");
    expect(chat.getState()).toEqual(empty);
    chat.send("עוד", 12);
    expect(send).toHaveBeenCalledTimes(1);
    expect(onRedirect).not.toHaveBeenCalled();
  });

  it("test_a_late_answer_after_new_chat_is_ignored_and_does_not_free_the_new_lock", async () => {
    const { chat, sends, send } = setup();
    chat.send("ישנה", 12);
    chat.reset();
    expect(chat.getState()).toEqual(empty);
    chat.send("חדשה", 12);
    await reply(sends[0], "תשובה ישנה");
    expect(contents(chat)).toEqual(["חדשה"]);
    expect(chat.getState().waiting).toBe(true);
    chat.send("שלישית", 12);
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("test_a_late_answer_after_a_user_switch_is_ignored", async () => {
    const { chat, sends, send } = setup();
    chat.send("שאלה של א", 12);
    chat.claim("therapist-b");
    expect(chat.getState()).toEqual(empty);
    await reply(sends[0], "תשובה של א");
    expect(chat.getState()).toEqual(empty);
    chat.send("שאלה של ב", 12);
    expect(send.mock.calls[1][2]).toBe("therapist-b");
    expect(send.mock.calls[1][1]).not.toBe(send.mock.calls[0][1]); // a new conversation id
  });

  it("keeps everything when the same therapist claims it again", () => {
    const { chat } = setup();
    chat.setDraft("טיוטה");
    chat.claim("therapist-a");
    expect(chat.getState().draft).toBe("טיוטה");
  });

  it("test_the_server_saying_another_user_is_logged_in_clears_the_conversation", async () => {
    const { chat, sends, send } = setup();
    chat.send("שאלה של א", 12);
    sends[0].resolve({ ok: false, changed: true, owner: "therapist-b" });
    await tick();
    expect(chat.getState()).toEqual({ ...empty, error: ASSISTANT_MESSAGES.switched });
    chat.send("שאלה", 12);
    expect(send.mock.calls[1][2]).toBe("therapist-b");
  });

  it("test_an_expired_session_clears_everything_and_goes_to_login", async () => {
    const { chat, sends, onRedirect } = setup();
    chat.send("שאלה", 12);
    const redirect = new Redirect("/login");
    sends[0].reject(redirect);
    await tick();
    expect(chat.getState()).toEqual(empty);
    expect(onRedirect).toHaveBeenCalledWith(redirect);
  });
});

describe("a session that ended without a redirect (the proxy, or a logout in another tab)", () => {
  it.each([
    ["message", (chat: ReturnType<typeof createConversation>) => chat.send("עוד שאלה", 12), "sends"],
    ["brief", (chat: ReturnType<typeof createConversation>) => chat.brief("patient-1", "נועה"), "briefs"],
  ] as const)("test_a_failed_%s_with_no_session_clears_everything_and_leaves", async (_, start, list) => {
    const s = setup();
    s.chat.send("שאלה", 12);
    await reply(s.sends[0], "תשובה");
    s.chat.setDraft("טיוטה");
    s.signedOut.mockResolvedValue(true);
    start(s.chat);
    s[list][s[list].length - 1].reject(new Error("unexpected response"));
    await tick();
    expect(s.chat.getState()).toEqual(empty);
    expect(s.leave).toHaveBeenCalledTimes(1);
    s.chat.send("אחרי", 12);
    expect(s.chat.getState()).toEqual(empty);
  });

  it("keeps the conversation when the request failed and the session is still there", async () => {
    const { chat, sends, leave, signedOut } = setup();
    chat.send("שאלה", 12);
    sends[0].reject(new Error("network"));
    await tick();
    expect(signedOut).toHaveBeenCalledTimes(1);
    expect(leave).not.toHaveBeenCalled();
    expect(chat.getState()).toMatchObject({ draft: "שאלה", waiting: false, error: ASSISTANT_MESSAGES.failed });
  });

  it("can be asked from outside, and asks nothing when there is nothing to clear", async () => {
    const { chat, leave, signedOut } = setup();
    signedOut.mockResolvedValue(true);
    await chat.verify();
    expect(signedOut).not.toHaveBeenCalled();
    chat.setDraft("טיוטה");
    await chat.verify();
    expect(chat.getState()).toEqual(empty);
    expect(leave).toHaveBeenCalledTimes(1);
  });
});

describe("the reload after a deploy", () => {
  it("test_waits_only_while_an_answer_is_pending", async () => {
    const { chat, sends } = setup();
    expect(reloadHeld()).toBe(false);
    chat.send("שאלה", 12);
    expect(reloadHeld()).toBe(true);
    await reply(sends[0], "תשובה");
    expect(reloadHeld()).toBe(false);
    chat.send("שוב", 12);
    chat.reset();
    expect(reloadHeld()).toBe(false);
  });
});

describe("where the conversation is kept", () => {
  it("test_the_store_and_the_provider_touch_no_browser_storage", () => {
    for (const name of ["./conversation.ts", "./ConversationProvider.tsx"]) {
      expect(readFileSync(new URL(name, import.meta.url), "utf8")).not.toMatch(/localStorage|sessionStorage|indexedDB|document\.cookie/);
    }
  });
});

describe("near the end of the chat", () => {
  it.each([
    [500, true],
    [430, true],
    [400, false],
    [0, false],
  ])("with a scroll top of %i in 1000px seen through 500px: %s", (scrollTop, near) => {
    expect(isNearEnd({ scrollTop, scrollHeight: 1000, clientHeight: 500 })).toBe(near);
  });
});

describe("where a new answer is shown", () => {
  const box = { scrollTop: 400, scrollHeight: 900, clientHeight: 300, getBoundingClientRect: () => ({ top: 100 }) };
  const answer = (height: number, top: number) => ({ offsetHeight: height, getBoundingClientRect: () => ({ top }) });

  it("opens an answer taller than the window at its start", () => {
    expect(newestPosition(box, answer(500, 250))).toEqual({ top: 550, atEnd: false });
  });

  it("opens at its start an answer the end would cut, though it is no taller than the window", () => {
    expect(newestPosition(box, answer(300, 287))).toEqual({ top: 587, atEnd: false });
  });

  it("goes to the end for an answer that fits, and for no answer", () => {
    expect(newestPosition(box, answer(200, 450))).toEqual({ top: 900, atEnd: true });
    expect(newestPosition(box, null)).toEqual({ top: 900, atEnd: true });
  });
});
