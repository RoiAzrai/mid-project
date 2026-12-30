import type { ReactNode } from "react";

import { AppShell } from "../../components/AppShell";
import { getConfig } from "../../lib/config";
import { NAV } from "../../lib/nav";
import { requireSession } from "../../lib/session";
import { ConversationProvider } from "./assistant/ConversationProvider";
import { SessionGuard } from "./SessionGuard";
import { SessionReminder } from "./SessionReminder";

export default async function TherapistLayout({ children }: { children: ReactNode }) {
  const session = await requireSession("therapist");
  const checkTimeoutMs = getConfig().SERVICE_TIMEOUT_SECONDS * 1000;
  return (
    // Around the whole shell, so the conversation survives moving between therapist screens. A new therapist
    // here is a new provider.
    <ConversationProvider key={session.therapistId} owner={session.therapistId} checkTimeoutMs={checkTimeoutMs}>
      <SessionGuard owner={session.therapistId} checkTimeoutMs={checkTimeoutMs}>
        <AppShell label="ניווט מטפל/ת" links={NAV.therapist} displayName={session.displayName}>
          <SessionReminder />
          {children}
        </AppShell>
      </SessionGuard>
    </ConversationProvider>
  );
}
