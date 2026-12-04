import type { ReactNode } from "react";

import { AppShell } from "../../components/AppShell";
import { requireSession } from "../../lib/session";

const LINKS = [
  { href: "/patient/booking", text: "קביעת תור" },
  { href: "/patient/notes", text: "הסיכומים שלי" },
];

// No name: the patient cannot read their own profile (GET /patients/{id} is therapist only).
export default async function PatientLayout({ children }: { children: ReactNode }) {
  await requireSession("patient");
  return (
    <AppShell label="ניווט מטופל/ת" links={LINKS} greeting="שלום!">
      {children}
    </AppShell>
  );
}
