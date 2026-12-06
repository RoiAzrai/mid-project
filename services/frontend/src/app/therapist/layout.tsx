import type { ReactNode } from "react";

import { AppShell } from "../../components/AppShell";
import { requireSession } from "../../lib/session";

const LINKS = [
  { href: "/therapist/schedule", text: "יומן" },
  { href: "/therapist/patients", text: "מטופלים" },
];

export default async function TherapistLayout({ children }: { children: ReactNode }) {
  const session = await requireSession("therapist");
  return (
    <AppShell label="ניווט מטפל/ת" links={LINKS} user={<bdi className="ltr">{session.therapistId}</bdi>}>
      {children}
    </AppShell>
  );
}
