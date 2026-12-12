// The therapist's assistant. The conversation lives in the screen only: nothing is stored.
import { getConfig } from "../../../lib/config";
import { requireSession } from "../../../lib/session";
import { AssistantChat } from "./AssistantChat";
import { ChatHeader } from "./ChatHeader";

export const dynamic = "force-dynamic";

export default async function Page() {
  await requireSession("therapist");
  return (
    <>
      <ChatHeader />
      <AssistantChat maxMessages={getConfig().ASSISTANT_MAX_MESSAGES} />
    </>
  );
}
