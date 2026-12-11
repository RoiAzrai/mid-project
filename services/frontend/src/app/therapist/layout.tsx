import type { ReactNode } from "react";

import { AppShell } from "../../components/AppShell";
import { NAV } from "../../lib/nav";
import { requireSession } from "../../lib/session";
import { SessionReminder } from "./SessionReminder";

export default async function TherapistLayout({ children }: { children: ReactNode }) {
  const session = await requireSession("therapist");
  return (
    <AppShell label="ניווט מטפל/ת" links={NAV.therapist} displayName={session.displayName}>
      {children}
      <SessionReminder />
    </AppShell>
  );
}
