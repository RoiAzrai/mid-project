import type { Role } from "./tokens";

/** `section`: items with the same section are listed under one heading (the rest have none). */
export type NavItem = { href: string; text: string; section?: string };

/** The sidebar of each role. Every href has a page (nav.test.ts checks it). */
export const NAV: Record<Role, NavItem[]> = {
  patient: [
    { href: "/patient", text: "ראשי" },
    { href: "/patient/booking", text: "קביעת תור" },
    { href: "/patient/notes", text: "הסיכומים שלי" },
    { href: "/patient/consent", text: "הסכמה להקלטה" },
  ],
  therapist: [
    { href: "/therapist", text: "מסך ראשי" },
    { href: "/therapist/schedule", text: "סיכום שבועי" },
    { href: "/therapist/patients", text: "מטופלים וסיכומים" },
    { href: "/therapist/assistant", text: "העוזר האישי" },
    { href: "/therapist/availability", text: "עריכת זמינות", section: "אפשרויות" },
    { href: "/therapist/medical-sources", text: "ניהול מקורות רפואיים", section: "אפשרויות" },
  ],
};

/** The item for the open screen: the longest href the path is on, so "ראשי" is current only on the home. */
export function currentHref(path: string, items: NavItem[]): string | null {
  const matches = items.filter((item) => path === item.href || path.startsWith(`${item.href}/`));
  return matches.reduce<NavItem | null>((best, item) => (!best || item.href.length > best.href.length ? item : best), null)
    ?.href ?? null;
}
