"use client";

// Holds the conversation in the therapist layout, so it survives moving between therapist screens. Leaving
// the layout (logout, an expired session, a full reload) drops it.
import { unstable_rethrow } from "next/navigation";
import { createContext, startTransition, useContext, useEffect, useRef, useState, type ReactNode } from "react";

import { createChatBriefAction, sendMessageAction } from "./actions";
import { createConversation, type Conversation } from "./conversation";

const ConversationContext = createContext<Conversation | null>(null);

export function ConversationProvider({ owner, children }: { owner: string; children: ReactNode }) {
  const [conversation] = useState(() =>
    createConversation({
      owner,
      send: sendMessageAction,
      brief: createChatBriefAction,
      rethrow: unstable_rethrow,
      // A redirect to /login (401) has to reach Next's boundary.
      onRedirect: (redirect) =>
        startTransition(() => {
          throw redirect;
        }),
      // The proxy refuses an action with no session before it runs: no redirect arrives, so ask.
      // A check that fails says nothing about the session: the conversation stays.
      signedOut: async () => {
        try {
          return (await fetch("/session", { cache: "no-store" })).status === 401;
        } catch {
          return false;
        }
      },
      leave: () => window.location.replace("/login"),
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
