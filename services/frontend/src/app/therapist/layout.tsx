import type { ReactNode } from "react";

import { AppShell } from "../../components/AppShell";
import { NAV } from "../../lib/nav";
import { requireSession } from "../../lib/session";
import { ConversationProvider } from "./assistant/ConversationProvider";
import { SessionReminder } from "./SessionReminder";

export default async function TherapistLayout({ children }: { children: ReactNode }) {
  const session = await requireSession("therapist");
  return (
    // Around the whole shell, so the conversation survives moving between therapist screens. A new therapist
    // here is a new provider.
    <ConversationProvider key={session.therapistId} owner={session.therapistId}>
      <AppShell label="ניווט מטפל/ת" links={NAV.therapist} displayName={session.displayName}>
        <SessionReminder />
        {children}
      </AppShell>
    </ConversationProvider>
  );
}
