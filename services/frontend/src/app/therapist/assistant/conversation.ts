// The therapist's conversation with Togepy, and the one request that may be running. It outlives the chat
// screen (ConversationProvider holds it in the therapist layout) and lives in this tab's memory only: it is
// clinical text, so it is never written to the browser's storage, a cookie or a server. No React here.
import { ASSISTANT_MESSAGES, briefReply, MESSAGE_MAX_CHARS, newSessionId, recentMessages, type AssistantAnswer, type ChatMessage } from "../../../lib/assistant";
import type { BriefView } from "../../../lib/brief";
import { messageFor } from "../../../lib/messages.he";
import { holdReload } from "../../../lib/version-reload";

export type Turn = ChatMessage & { answer?: AssistantAnswer };
/** `briefFor`: the patient whose brief is being written now. `askedOn`: not there until a question is sent; then whose
 * page was open when the last one was (null: no patient's). */
export type ConversationState = { turns: Turn[]; draft: string; waiting: boolean; error: string | null; briefFor?: string; askedOn?: string | null };
/** `turn`: the message to open at, once. `shown`: how many messages the chat screen has placed. More than that arrived while it was away. */
export type ScrollPosition = { top: number; atEnd: boolean; shown?: number; turn?: number };

/** `changed`: another therapist is logged in now; `owner` is that therapist. `expired`: nobody is. */
type Refused = { ok: false; message: string } | { ok: false; changed: true; owner: string } | { ok: false; expired: true };

type Deps = {
  owner: string;
  send: (messages: ChatMessage[], sessionId: string, owner: string) => Promise<{ ok: true; answer: AssistantAnswer } | Refused>;
  brief: (patientId: string, owner: string, withName?: boolean) => Promise<{ ok: true; brief: BriefView; name?: string } | Refused>;
  /** The brief that is saved already: no model call. */
  savedBrief: (patientId: string, owner: string) => Promise<{ ok: true; brief: BriefView; name?: string } | Refused>;
  /** Whose session the server says this browser holds: this therapist's ("mine"), nobody's, or another
   * therapist's. "unknown": no clear answer, so nothing is done. */
  session: (owner: string) => Promise<"mine" | "none" | "other" | "unknown">;
  /** True on the chat screen. Any other screen may hold typed text, so it is never left from here. */
  onChat: () => boolean;
  /** A full load: of /login, or of the chat for the therapist who is logged in now. */
  leave: (to: "login" | "chat") => void;
};

export type Conversation = ReturnType<typeof createConversation>;

/** How far from the last line still counts as being at the end, in pixels. */
const NEAR_END = 80;
export const isNearEnd = ({ scrollTop, scrollHeight, clientHeight }: { scrollTop: number; scrollHeight: number; clientHeight: number }) =>
  scrollHeight - scrollTop - clientHeight <= NEAR_END;

type Box = { scrollTop: number; scrollHeight: number; clientHeight: number; offsetHeight?: number; getBoundingClientRect: () => { top: number; height?: number } };

/** Where the chat window goes for something new: to the end, unless that would cut off the start of the new
 * answer (a long one, or a brief); then it opens at the answer's start. */
export function newestPosition(box: Box, answer: { getBoundingClientRect: () => { top: number } } | null) {
  if (answer) {
    const seen = box.getBoundingClientRect();
    // The window is drawn smaller while it opens; the scroll is in its real size.
    const scale = (seen.height ?? 0) / (box.offsetHeight ?? 0) || 1;
    const start = box.scrollTop + (answer.getBoundingClientRect().top - seen.top) / scale;
    if (start < box.scrollHeight - box.clientHeight) return { top: start, atEnd: false };
  }
  return { top: box.scrollHeight, atEnd: true };
}

const EMPTY: ConversationState = { turns: [], draft: "", waiting: false, error: null };
const START: ScrollPosition = { top: 0, atEnd: true };

const joined = (...parts: string[]) => parts.filter(Boolean).join(" ").slice(0, MESSAGE_MAX_CHARS);

export function createConversation(deps: Deps) {
  // null: another therapist is logged in, and the server's check does not say who. The next chat screen does.
  let owner: string | null = deps.owner;
  let state = EMPTY;
  let scroll = START;
  let sessionId: string | null = null;
  // A request belongs to the generation it started in: after a clear its result is thrown away.
  let generation = 0;
  let running = false;
  let closed = false;
  /** The session was found to be over or another therapist's: the screens around still hold the old names. */
  let gone = false;
  /** How many chats are on the screen now, and whether something came while there was none. */
  let watchers = 0;
  let unread = false;
  let letGo = () => {};
  /** A draft whose window is closed is in no field the reload after a deploy can see (version-reload.ts). */
  let draftHold: (() => void) | null = null;
  const holdDraft = () => {
    if (state.draft && !draftHold) draftHold = holdReload();
    else if (!state.draft && draftHold) {
      draftHold();
      draftHold = null;
    }
  };
  const listeners = new Set<() => void>();

  const set = (patch: Partial<ConversationState>) => {
    state = { ...state, ...patch };
    holdDraft();
    listeners.forEach((listener) => listener());
  };

  /** Everything the conversation holds. Listeners are not told: claim() calls this while a screen renders. */
  function clear() {
    generation += 1;
    running = false;
    sessionId = null;
    unread = false;
    scroll = START;
    state = EMPTY;
    holdDraft();
    letGo();
  }

  /** The session this belongs to is over: clear, and say why. The chat screen is loaded again in full. Another
   * screen stays, for what is typed there, and the conversation waits, empty, for `next`. */
  function end(to: "login" | "chat", error: string, next: string | null = owner) {
    clear();
    gone = true;
    const load = deps.onChat();
    // The owner stays on the chat screen: its page was rendered for the old one, and claim() would clear the notice.
    if (load) closed = true;
    else owner = next;
    set({ error });
    if (load) deps.leave(to);
  }

  function switched(next: string | null) {
    if (!closed && next !== owner) end("chat", ASSISTANT_MESSAGES.switched, next);
  }

  function back() {
    gone = false;
    set({});
  }

  /** Asks whose session this is, and clears if it is nobody's or another therapist's. null: there is no owner
   * to ask about. */
  async function sessionNow() {
    const asked = owner;
    if (closed || asked === null) return null;
    const answer = await deps.session(asked);
    // The owner changed meanwhile: the answer was about someone else.
    if (closed || asked !== owner) return null;
    if (answer === "none") end("login", messageFor("expired"));
    else if (answer === "other") switched(null);
    else if (answer === "mine" && gone) back();
    return answer;
  }

  /** As sessionNow. True when nothing of the conversation may stay. `strict`: no clear answer counts as another
   * therapist. */
  async function askSession(strict: boolean): Promise<boolean> {
    const answer = await sessionNow();
    if (strict && answer === "unknown") switched(null);
    else if (answer !== "none" && answer !== "other") return false;
    return true;
  }

  let checking: Promise<boolean> | null = null;

  /** One check at a time: who asks meanwhile gets the same answer. */
  function check(): Promise<boolean> {
    return (checking ??= askSession(false).finally(() => {
      checking = null;
    }));
  }

  /** One request at a time, for messages and briefs alike. `failed` puts the screen back. */
  function run<Value extends object>(work: () => Promise<({ ok: true } & Value) | Refused>, done: (value: Value) => void, failed: (message: string) => void) {
    const mine = generation;
    const stale = () => closed || mine !== generation;
    running = true;
    // A new version of the app waits for the answer (version-reload.ts).
    letGo = holdReload();
    void work()
      .then(async (result) => {
        if (stale()) return;
        if (!result.ok && "changed" in result) return switched(result.owner);
        if (!result.ok && "expired" in result) return end("login", messageFor("expired"));
        // Another therapist may have logged in while this was on its way: no reply is shown before the server
        // says the session is still the owner's. Not check(): one that began before the reply is too old.
        if ((await askSession(true)) || stale()) return;
        unread = watchers === 0;
        if (result.ok) return done(result);
        failed(result.message);
      })
      .catch(async () => {
        // No reply came, so there is none to hide: with no clear answer the question goes back to the draft.
        if (closed || (await askSession(false))) return;
        if (stale()) return;
        unread = watchers === 0;
        failed(ASSISTANT_MESSAGES.failed);
      })
      .finally(() => {
        if (stale()) return;
        running = false;
        letGo();
        set({ waiting: false, briefFor: undefined });
      });
  }

  /** `keep` stays in the draft: a ready question does not replace what was typed. `page`: whose page is open. */
  function send(content: string, max: number, keep = "", page: string | null = null) {
    if (closed || running || !content) return;
    const before = state.turns;
    const askedBefore = state.askedOn;
    const asked: Turn[] = [...before, { role: "user", content }];
    const id = (sessionId ??= newSessionId());
    scroll = { ...scroll, atEnd: true };
    set({ turns: asked, draft: keep, error: null, waiting: true, askedOn: page });
    run<{ answer: AssistantAnswer }>(
      () => deps.send(recentMessages(asked, max), id, owner!),
      ({ answer }) => set({ turns: [...asked, { role: "assistant", content: answer.reply, answer }] }),
      // What was typed is never replaced by a ready question that failed.
      (message) => set({ turns: before, draft: keep ? state.draft : joined(content, state.draft), error: message, askedOn: askedBefore }),
    );
  }

  return {
    getState: () => state,
    owner: () => owner ?? undefined,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    scroll: () => scroll,
    saveScroll(next: ScrollPosition) {
      scroll = next;
    },
    setDraft(next: string | ((draft: string) => string)) {
      if (closed) return; // dictation of the session that is over may still hand over its text
      set({ draft: typeof next === "function" ? next(state.draft) : next });
    },
    send,
    /** A chat is on the screen until the returned function is called: what comes is seen. */
    watch() {
      watchers += 1;
      if (unread) {
        unread = false;
        set({});
      }
      return () => void (watchers -= 1);
    },
    /** A reply, or its failure, came while no chat was on the screen. */
    unread: () => unread,
    gone: () => gone,
    /** The brief of a listed patient, shown as a message. The id comes from the list, never from a text. The
     * reminder card may have no name: the server is asked for it. `shown` runs once the brief is in the chat, never
     * after a failure. `saved`: the brief that exists is shown, and none is written. */
    brief(patientId: string, name?: string, shown?: () => void, saved = false) {
      if (closed || running) return;
      const before = state.turns;
      scroll = { ...scroll, atEnd: true };
      set({ error: null, waiting: true, briefFor: patientId });
      run<{ brief: BriefView; name?: string }>(
        () => (saved ? deps.savedBrief(patientId, owner!) : name ? deps.brief(patientId, owner!) : deps.brief(patientId, owner!, true)),
        ({ brief, name: found }) => {
          const reply = briefReply(name ?? found);
          const answer: AssistantAnswer = { reply, patientId, brief, handbookSources: [], patients: [], missingSummaries: [] };
          set({ turns: [...before, { role: "assistant", content: reply, answer }] });
          shown?.();
        },
        (message) => set({ error: message }),
      );
    },
    /** "שיחה חדשה". */
    reset() {
      clear();
      set({});
    },
    /** The reminder's check: every minute, and when the tab is returned to. Asks only when there is something to
     * clear; true when it cleared. `held`: the screen holds a name apart from the conversation. */
    verify(held = false): Promise<boolean> {
      if (!held && state.turns.length === 0 && !state.draft && !state.waiting) return Promise.resolve(false);
      return check();
    },
    /** For a reply that is not part of the conversation (the reminder card): true only when the server says the
     * session is still the owner's. No clear answer: the reply is not shown, and the conversation stays. */
    confirm: async () => (await sessionNow()) === "mine",
    /** After a session that was over: `next` is the therapist these screens were rendered for. Once the server says
     * the session is theirs again, the conversation is too, and nothing of anyone between is in it. */
    async recover(next: string) {
      if (closed || (!gone && owner === next)) return;
      if ((await deps.session(next)) !== "mine" || closed) return;
      if (owner !== null && owner !== next) clear();
      owner = next;
      back();
    },
    /** The server says who is logged in now (the reminder's check). */
    switched,
    /** The chat screen says who is logged in: another therapist gets an empty conversation. */
    claim(next: string) {
      if (next === owner) return;
      gone = false;
      // After a check that found another therapist: already empty, and its notice is kept for them.
      if (owner === null) return void (owner = next);
      clear();
      owner = next;
    },
    /** The therapist layout is gone (logout, expired session): clear, and take nothing more. */
    close() {
      clear();
      closed = true;
    },
  };
}
