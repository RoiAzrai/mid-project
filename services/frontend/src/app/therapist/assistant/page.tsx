// The therapist's assistant. The conversation lives in the screen only: nothing is stored.
import { PageHeader } from "../../../components/PageHeader";
import { ASSISTANT_MESSAGES } from "../../../lib/assistant";
import { getConfig } from "../../../lib/config";
import { requireSession } from "../../../lib/session";
import { AssistantChat } from "./AssistantChat";

export const dynamic = "force-dynamic";

export default async function Page() {
  await requireSession("therapist");
  return (
    <>
      <PageHeader title="העוזר האישי" context={ASSISTANT_MESSAGES.unsaved} />
      <AssistantChat maxMessages={getConfig().ASSISTANT_MAX_MESSAGES} />
    </>
  );
}
