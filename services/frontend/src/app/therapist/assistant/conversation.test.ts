// The conversation that outlives the chat screen: its lock and what may be written into it. No React.
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ASSISTANT_MESSAGES, type AssistantAnswer } from "../../../lib/assistant";
import type { BriefView } from "../../../lib/brief";
import { messageFor } from "../../../lib/messages.he";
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
  const savedBrief = vi.fn(async (..._args: unknown[]): Promise<any> => ({ ok: true, brief: BRIEF }));
  const onChat = vi.fn(() => true);
  const session = vi.fn(async (_: string): Promise<"mine" | "none" | "other" | "unknown"> => "mine");
  const leave = vi.fn();
  const chat = createConversation({ owner: "therapist-a", send, brief, savedBrief, onChat, session, leave });
  made.push(chat);
  return { chat, send, brief, savedBrief, sends, briefs, onChat, session, leave };
}
const reply = async (d: { resolve: (v: unknown) => void }, text: string) => {
  d.resolve({ ok: true, answer: answer(text) });
  await tick();
};
const contents = (chat: ReturnType<typeof createConversation>) => chat.getState().turns.map((turn) => turn.content);
const EXPIRED = messageFor("expired");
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
});

describe("a brief asked for inside the chat", () => {
  it("is an assistant message with the brief and the patient id it was asked with", async () => {
    const { chat, briefs } = setup();
    chat.brief("patient-1", "נועה");
    expect(chat.getState()).toMatchObject({ waiting: true, briefFor: "patient-1" });
    briefs[0].resolve({ ok: true, brief: BRIEF });
    await tick();
    expect(chat.getState().briefFor).toBeUndefined();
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
    const { chat, sends, send, leave } = setup();
    chat.send("שאלה", 12);
    chat.close(); // the therapist layout is gone: logout, or an expired session
    expect(chat.getState()).toEqual(empty);
    await reply(sends[0], "תשובה");
    expect(chat.getState()).toEqual(empty);
    chat.send("עוד", 12);
    expect(send).toHaveBeenCalledTimes(1);
    expect(leave).not.toHaveBeenCalled();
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

  const OTHER = { ok: false, changed: true, owner: "therapist-b" };

  it("test_the_server_saying_another_user_is_logged_in_clears_and_loads_the_chat_again", async () => {
    const { chat, sends, send, leave } = setup();
    chat.send("שאלה של א", 12);
    sends[0].resolve(OTHER);
    await tick();
    expect(leave.mock.calls).toEqual([["chat"]]);
    chat.claim("therapist-a"); // the old page renders once more, for the old therapist
    expect(chat.getState()).toEqual({ ...empty, error: ASSISTANT_MESSAGES.switched });
    chat.send("שאלה", 12); // until the load
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("test_a_switch_seen_from_another_screen_clears_and_leaves_that_screen_alone", async () => {
    const { chat, sends, send, leave, onChat } = setup();
    chat.send("שאלה של א", 12);
    onChat.mockReturnValue(false);
    sends[0].resolve(OTHER);
    await tick();
    expect(chat.getState()).toEqual({ ...empty, error: ASSISTANT_MESSAGES.switched });
    expect(leave).not.toHaveBeenCalled();
    chat.send("שאלה של ב", 12);
    expect(send.mock.calls[1][2]).toBe("therapist-b");
  });

  it("test_the_minute_check_clears_an_idle_chat_of_another_therapist_and_drops_a_late_answer", async () => {
    const { chat, sends, leave } = setup();
    chat.send("שאלה של א", 12);
    chat.switched("therapist-a"); // the same one: nothing
    expect(chat.getState().waiting).toBe(true);
    chat.switched("therapist-b");
    await reply(sends[0], "תשובה של א");
    expect(chat.getState()).toEqual({ ...empty, error: ASSISTANT_MESSAGES.switched });
    expect(leave.mock.calls).toEqual([["chat"]]);
  });

  it.each([
    ["the chat screen", true],
    ["another screen, which may hold typed text", false],
  ])("test_an_expired_session_clears_everything_and_goes_to_login_only_from_the_chat: on %s", async (_, inChat) => {
    const { chat, sends, leave, onChat } = setup();
    onChat.mockReturnValue(inChat);
    chat.send("שאלה", 12);
    sends[0].resolve({ ok: false, expired: true });
    await tick();
    expect(chat.getState()).toEqual({ ...empty, error: EXPIRED });
    expect(leave.mock.calls).toEqual(inChat ? [["login"]] : []);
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
    s.session.mockResolvedValue("none");
    start(s.chat);
    s[list][s[list].length - 1].reject(new Error("unexpected response"));
    await tick();
    expect(s.chat.getState()).toEqual({ ...empty, error: EXPIRED });
    expect(s.leave.mock.calls).toEqual([["login"]]);
    s.chat.send("אחרי", 12);
    expect(s.chat.getState()).toEqual({ ...empty, error: EXPIRED });
  });

  it("clears and stays when that is found out on another screen", async () => {
    const { chat, sends, leave, session, onChat } = setup();
    onChat.mockReturnValue(false);
    session.mockResolvedValue("none");
    chat.send("שאלה", 12);
    sends[0].reject(new Error("unexpected response"));
    await tick();
    expect(chat.getState()).toEqual({ ...empty, error: EXPIRED });
    expect(leave).not.toHaveBeenCalled();
  });

  it("keeps the conversation when the request failed and the session is still there", async () => {
    const { chat, sends, leave, session } = setup();
    chat.send("שאלה", 12);
    sends[0].reject(new Error("network"));
    await tick();
    expect(session).toHaveBeenCalledTimes(1);
    expect(leave).not.toHaveBeenCalled();
    expect(chat.getState()).toMatchObject({ draft: "שאלה", waiting: false, error: ASSISTANT_MESSAGES.failed });
  });

  it("can be asked from outside, and asks nothing when there is nothing to clear", async () => {
    const { chat, leave, session } = setup();
    session.mockResolvedValue("none");
    await chat.verify();
    expect(session).not.toHaveBeenCalled();
    chat.setDraft("טיוטה");
    await chat.verify();
    expect(chat.getState()).toEqual({ ...empty, error: EXPIRED });
    expect(leave).toHaveBeenCalledTimes(1);
  });
});

describe("the server says another therapist is logged in, while an answer is pending", () => {
  const pending = async (inChat: boolean) => {
    const s = setup();
    s.onChat.mockReturnValue(inChat);
    s.chat.send("שאלה של א", 12);
    s.session.mockResolvedValue("other");
    expect(await s.chat.verify()).toBe(true);
    return s;
  };

  it.each([
    ["the chat screen", true, [["chat"]]],
    ["another screen", false, []],
  ])("test_it_clears_at_once_and_the_late_answer_never_appears: on %s", async (_, inChat, left) => {
    const { chat, sends, leave, session } = await pending(inChat);
    expect(session.mock.calls).toEqual([["therapist-a"]]);
    expect(chat.getState()).toEqual({ ...empty, error: ASSISTANT_MESSAGES.switched });
    expect(leave.mock.calls).toEqual(left);
    await reply(sends[0], "תשובה של א");
    expect(chat.getState()).toEqual({ ...empty, error: ASSISTANT_MESSAGES.switched });
  });

  it("keeps the notice for the next therapist's chat screen, and then works for them", async () => {
    const { chat, send } = await pending(false);
    expect(chat.owner()).toBeUndefined();
    chat.claim("therapist-b");
    expect(chat.getState().error).toBe(ASSISTANT_MESSAGES.switched);
    chat.send("שאלה של ב", 12);
    expect(send.mock.calls[1][2]).toBe("therapist-b");
  });

  it("does nothing on no clear answer", async () => {
    const { chat, session, leave } = setup();
    chat.send("שאלה", 12);
    session.mockResolvedValue("unknown");
    expect(await chat.verify()).toBe(false);
    expect(chat.getState()).toMatchObject({ waiting: true });
    expect(leave).not.toHaveBeenCalled();
  });

  it("asks once at a time, and ignores an answer about an owner who is gone", async () => {
    const { chat, session } = setup();
    chat.setDraft("טיוטה");
    let answer!: (value: "other") => void;
    session.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)));
    const first = chat.verify();
    expect(chat.verify()).toBe(first);
    chat.claim("therapist-b");
    chat.setDraft("טיוטה של ב");
    answer("other");
    expect(await first).toBe(false);
    expect(chat.getState().draft).toBe("טיוטה של ב");
  });
});

describe("a reply that arrives after another therapist logged in on this browser", () => {
  const replies = [
    ["a message's answer", (s: ReturnType<typeof setup>) => s.chat.send("שאלה של א", 12), "sends", { ok: true, answer: answer("תשובה של א") }],
    ["a message's error", (s: ReturnType<typeof setup>) => s.chat.send("שאלה של א", 12), "sends", { ok: false, message: "שגיאה של א" }],
    ["a brief", (s: ReturnType<typeof setup>) => s.chat.brief("patient-1", "נועה"), "briefs", { ok: true, brief: BRIEF }],
    ["a brief's error", (s: ReturnType<typeof setup>) => s.chat.brief("patient-1", "נועה"), "briefs", { ok: false, message: "שגיאה של א" }],
  ] as const;
  /** Everything the screen was ever given, not only what it holds at the end. */
  const record = (chat: ReturnType<typeof createConversation>) => {
    const states: string[] = [];
    chat.subscribe(() => states.push(JSON.stringify(chat.getState())));
    return states;
  };

  it.each(replies.flatMap(([name, start, list, result]) => (["other", "unknown"] as const).map((who) => [name, who, start, list, result] as const)))(
    "test_%s_is_never_shown_and_the_chat_is_cleared_when_the_session_is_%s",
    async (_, who, start, list, result) => {
      const s = setup();
      start(s);
      s.chat.setDraft("טיוטה של א");
      s.session.mockResolvedValue(who);
      const states = record(s.chat);
      s[list][0].resolve(result);
      await tick();
      expect(s.session.mock.calls).toEqual([["therapist-a"]]);
      expect(s.chat.getState()).toEqual({ ...empty, error: ASSISTANT_MESSAGES.switched });
      expect(states).toEqual([JSON.stringify({ ...empty, error: ASSISTANT_MESSAGES.switched })]);
      expect(s.leave.mock.calls).toEqual([["chat"]]);
      expect(reloadHeld()).toBe(false);
    },
  );

  it("test_a_reply_after_a_logout_is_never_shown_and_login_is_loaded", async () => {
    const { chat, sends, session, leave } = setup();
    chat.send("שאלה", 12);
    session.mockResolvedValue("none");
    await reply(sends[0], "תשובה");
    expect(chat.getState()).toEqual({ ...empty, error: EXPIRED });
    expect(leave.mock.calls).toEqual([["login"]]);
  });

  it("test_a_reply_waits_for_the_session_check_and_then_appears_for_its_own_therapist", async () => {
    const { chat, sends, session } = setup();
    const check = deferred<"mine">();
    session.mockImplementation(() => check.promise);
    chat.send("שאלה", 12);
    await reply(sends[0], "תשובה");
    expect(contents(chat)).toEqual(["שאלה"]);
    expect(chat.getState().waiting).toBe(true);
    check.resolve("mine");
    await tick();
    expect(contents(chat)).toEqual(["שאלה", "תשובה"]);
    expect(chat.getState().waiting).toBe(false);
  });

  // The minute check asked before the switch: its "mine" says nothing about now.
  it("test_a_reply_asks_again_and_does_not_trust_a_check_that_began_before_it", async () => {
    const { chat, sends, session } = setup();
    const early = deferred<"mine">();
    chat.send("שאלה של א", 12);
    session.mockImplementationOnce(() => early.promise).mockResolvedValue("other");
    void chat.verify();
    sends[0].resolve({ ok: true, answer: answer("תשובה של א") });
    early.resolve("mine");
    await tick();
    expect(session).toHaveBeenCalledTimes(2);
    expect(chat.getState()).toEqual({ ...empty, error: ASSISTANT_MESSAGES.switched });
  });

  it("test_a_reply_is_dropped_when_the_screen_changes_hands_during_its_check", async () => {
    const { chat, sends, session } = setup();
    const check = deferred<"mine">();
    session.mockImplementation(() => check.promise);
    chat.send("שאלה של א", 12);
    await reply(sends[0], "תשובה של א");
    chat.claim("therapist-b");
    check.resolve("mine");
    await tick();
    expect(chat.getState()).toEqual(empty);
  });

  // Dictation may hand over its text a moment after the chat was cleared, while the page still loads.
  it("test_late_text_for_the_draft_is_dropped_once_the_chat_was_cleared", () => {
    const { chat } = setup();
    chat.switched("therapist-b");
    chat.setDraft((draft) => `${draft}הכתבה של א`);
    expect(chat.getState()).toEqual({ ...empty, error: ASSISTANT_MESSAGES.switched });
  });
});

describe("a reply while no chat is on the screen", () => {
  it("test_is_unread_until_a_chat_is_shown", async () => {
    const { chat, sends } = setup();
    const leave = chat.watch();
    chat.send("שאלה", 12);
    leave();
    expect(chat.unread()).toBe(false);
    await reply(sends[0], "תשובה");
    expect(chat.unread()).toBe(true);
    chat.watch();
    expect(chat.unread()).toBe(false);
  });

  it("is not unread when the chat is on the screen", async () => {
    const { chat, sends } = setup();
    chat.watch();
    chat.send("שאלה", 12);
    await reply(sends[0], "תשובה");
    expect(chat.unread()).toBe(false);
  });

  it("a failure is unread too: the question is back in the draft and nobody saw it", async () => {
    const { chat, sends } = setup();
    chat.send("שאלה", 12);
    sends[0].resolve({ ok: false, message: "שגיאה" });
    await tick();
    expect(chat.unread()).toBe(true);
  });

  it.each(["other", "unknown", "none"] as const)("test_a_late_reply_marks_nothing_when_the_session_is_%s", async (who) => {
    const { chat, sends, session, onChat } = setup();
    onChat.mockReturnValue(false);
    chat.send("שאלה של א", 12);
    session.mockResolvedValue(who);
    await reply(sends[0], "תשובה של א");
    expect(chat.unread()).toBe(false);
    expect(chat.gone()).toBe(true);
  });

  it("test_the_mark_goes_with_the_conversation_when_another_therapist_logs_in", async () => {
    const { chat, sends, onChat } = setup();
    onChat.mockReturnValue(false);
    chat.send("שאלה של א", 12);
    await reply(sends[0], "תשובה של א");
    chat.switched("therapist-b");
    expect(chat.unread()).toBe(false);
  });
});

describe("a session that is over", () => {
  it("is over until the server says it is the owner's again", async () => {
    const { chat, session, onChat } = setup();
    onChat.mockReturnValue(false);
    chat.setDraft("טיוטה");
    session.mockResolvedValue("none");
    await chat.verify();
    expect(chat.gone()).toBe(true);
    await chat.recover("therapist-a");
    expect(chat.gone()).toBe(true);
    session.mockResolvedValue("mine");
    await chat.recover("therapist-a");
    expect(chat.gone()).toBe(false);
    expect(chat.owner()).toBe("therapist-a");
  });

  it("test_nothing_of_the_therapist_between_is_left_for_the_one_who_is_back", async () => {
    const { chat, onChat } = setup();
    onChat.mockReturnValue(false);
    chat.switched("therapist-b");
    chat.claim("therapist-b");
    chat.setDraft("טיוטה של ב");
    await chat.recover("therapist-a");
    expect(chat.owner()).toBe("therapist-a");
    expect(chat.getState().draft).toBe("");
  });

  it("asks also with no conversation, when the screen holds a name", async () => {
    const { chat, session, onChat } = setup();
    onChat.mockReturnValue(false);
    session.mockResolvedValue("other");
    expect(await chat.verify(true)).toBe(true);
    expect(chat.gone()).toBe(true);
  });
});

describe("a brief that is saved already", () => {
  it("is read and shown, and none is written", async () => {
    const { chat, brief, savedBrief } = setup();
    chat.brief("patient-1", "נועה", undefined, true);
    await tick();
    expect(brief).not.toHaveBeenCalled();
    expect(savedBrief.mock.calls).toEqual([["patient-1", "therapist-a"]]);
    expect(chat.getState().turns).toMatchObject([{ role: "assistant", answer: { patientId: "patient-1", brief: BRIEF } }]);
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

describe("a draft whose window is closed", () => {
  it("test_holds_the_reload_after_a_deploy_until_it_is_gone", () => {
    const { chat } = setup();
    chat.setDraft("טיוטה");
    expect(reloadHeld()).toBe(true);
    chat.setDraft("");
    expect(reloadHeld()).toBe(false);
    chat.setDraft("עוד");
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

  it("is right also while the opening window is still drawn small", () => {
    const small = { ...box, offsetHeight: 300, getBoundingClientRect: () => ({ top: 100, height: 30 }) };
    expect(newestPosition(small, answer(500, 115))).toEqual({ top: 550, atEnd: false });
  });

  it("goes to the end for an answer that fits, and for no answer", () => {
    expect(newestPosition(box, answer(200, 450))).toEqual({ top: 900, atEnd: true });
    expect(newestPosition(box, null)).toEqual({ top: 900, atEnd: true });
  });
});
