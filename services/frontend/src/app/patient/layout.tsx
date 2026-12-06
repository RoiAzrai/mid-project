import type { ReactNode } from "react";

import { AppShell } from "../../components/AppShell";
import { EmergencyLine } from "../../components/EmergencyLine";
import { requireSession } from "../../lib/session";

const LINKS = [
  { href: "/patient/booking", text: "התורים שלי" },
  { href: "/patient/notes", text: "הסיכומים שלי" },
];

// No name: the patient cannot read their own profile (GET /patients/{id} is therapist only).
export default async function PatientLayout({ children }: { children: ReactNode }) {
  await requireSession("patient");
  return (
    <AppShell label="ניווט מטופל/ת" links={LINKS} user="שלום" footer={<EmergencyLine />}>
      {children}
    </AppShell>
  );
}
