"use client";

// Holds the conversation in the therapist layout, so it survives moving between therapist screens. Leaving
// the layout (logout, an expired session, a full reload) drops it.
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";

import { putSwitched } from "../../../lib/assistant-handoff";
import { holdBrief } from "../../../lib/brief-pending";
import { SESSION_OWNER_HEADER } from "../../../lib/routes";
import { createChatBriefAction, sendMessageAction } from "./actions";
import { createConversation, type Conversation } from "./conversation";

export const CHAT_PATH = "/therapist/assistant";

const ConversationContext = createContext<Conversation | null>(null);

/** `checkTimeoutMs`: how long the session check may take. */
export function ConversationProvider({ owner, checkTimeoutMs, children }: { owner: string; checkTimeoutMs: number; children: ReactNode }) {
  const [conversation] = useState(() =>
    createConversation({
      owner,
      send: sendMessageAction,
      brief: (patientId, who, withName) => createChatBriefAction(patientId, who, withName).finally(holdBrief(patientId)),
      // A plain request, not a server action: it does not wait behind a pending answer. The proxy also refuses an
      // action with no session before it runs, so a failed one asks here too.
      // A check that fails or takes too long says nothing about the session: the conversation stays.
      session: async (who) => {
        try {
          const headers = { [SESSION_OWNER_HEADER]: encodeURIComponent(who) };
          const { status } = await fetch("/session", { cache: "no-store", headers, signal: AbortSignal.timeout(checkTimeoutMs) });
          return status === 204 ? "mine" : status === 401 ? "none" : status === 403 ? "other" : "unknown";
        } catch {
          return "unknown";
        }
      },
      onChat: () => window.location.pathname === CHAT_PATH,
      leave: (to) => {
        if (to === "chat") putSwitched(); // the page that loads says why the chat is empty
        window.location.replace(to === "chat" ? CHAT_PATH : "/login");
      },
    }),
  );
  // React's strict mode runs the cleanup and the effect again at once: only a real unmount closes.
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      queueMicrotask(() => {
        if (!mounted.current) conversation.close();
      });
    };
  }, [conversation]);
  return <ConversationContext.Provider value={conversation}>{children}</ConversationContext.Provider>;
}

export function useConversation(): Conversation {
  const conversation = useContext(ConversationContext);
  if (!conversation) throw new Error("the chat needs ConversationProvider (the therapist layout)");
  return conversation;
}
