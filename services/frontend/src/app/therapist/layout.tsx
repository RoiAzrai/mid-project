import type { ReactNode } from "react";

import { AppShell } from "../../components/AppShell";
import { getConfig } from "../../lib/config";
import { NAV } from "../../lib/nav";
import { requireSession } from "../../lib/session";
import { ConversationProvider } from "./assistant/ConversationProvider";
import { CurrentPatientProvider } from "./CurrentPatient";
import { SessionGuard } from "./SessionGuard";
import { TogepyBubble } from "./TogepyBubble";

export default async function TherapistLayout({ children }: { children: ReactNode }) {
  const session = await requireSession("therapist");
  const { SERVICE_TIMEOUT_SECONDS, ASSISTANT_MAX_MESSAGES } = getConfig();
  const checkTimeoutMs = SERVICE_TIMEOUT_SECONDS * 1000;
  return (
    // Around the whole shell, so the conversation survives moving between therapist screens. A new therapist
    // here is a new provider.
    <ConversationProvider key={session.therapistId} owner={session.therapistId} checkTimeoutMs={checkTimeoutMs}>
      <SessionGuard owner={session.therapistId} checkTimeoutMs={checkTimeoutMs}>
        <CurrentPatientProvider>
          <AppShell label="ניווט מטפל/ת" links={NAV.therapist} displayName={session.displayName}>
            {children}
            <TogepyBubble owner={session.therapistId} maxMessages={ASSISTANT_MAX_MESSAGES} />
          </AppShell>
        </CurrentPatientProvider>
      </SessionGuard>
    </ConversationProvider>
  );
}
