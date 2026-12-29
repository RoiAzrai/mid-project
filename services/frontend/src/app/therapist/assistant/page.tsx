// The therapist's assistant. The conversation lives in the tab's memory only: nothing is stored.
import type { Viewport } from "next";

import { getConfig } from "../../../lib/config";
import { requireSession } from "../../../lib/session";
import { AssistantChat } from "./AssistantChat";
import { ChatHeader } from "./ChatHeader";

export const dynamic = "force-dynamic";

/** Android Chrome: the keyboard makes the page shorter, so the composer stays above it. */
export const viewport: Viewport = { interactiveWidget: "resizes-content" };

export default async function Page() {
  const session = await requireSession("therapist");
  return (
    <>
      <ChatHeader />
      <AssistantChat key={session.therapistId} maxMessages={getConfig().ASSISTANT_MAX_MESSAGES} owner={session.therapistId} />
    </>
  );
}
