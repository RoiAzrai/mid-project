import type { ReactNode } from "react";

import { AppShell } from "../../components/AppShell";
import { EmergencyLine } from "../../components/EmergencyLine";
import { NAV } from "../../lib/nav";
import { requireSession } from "../../lib/session";

export default async function PatientLayout({ children }: { children: ReactNode }) {
  const session = await requireSession("patient");
  return (
    <AppShell label="ניווט מטופל/ת" links={NAV.patient} displayName={session.displayName} footer={<EmergencyLine />}>
      {children}
    </AppShell>
  );
}
