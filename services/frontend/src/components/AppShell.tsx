import Link from "next/link";
import type { ReactNode } from "react";

import { logout } from "../app/login/actions";
import styles from "./ui.module.css";

type Props = {
  label: string;
  links: { href: string; text: string }[];
  greeting: ReactNode;
  children: ReactNode;
};

/** The frame of every signed-in screen: navigation, who is signed in, logout. */
export function AppShell({ label, links, greeting, children }: Props) {
  return (
    <>
      <header className={styles.header}>
        <span className={styles.brand}>TheraBrief</span>
        <nav aria-label={label}>
          <ul className={styles.links}>
            {links.map((link) => (
              <li key={link.href}>
                <Link href={link.href}>{link.text}</Link>
              </li>
            ))}
          </ul>
        </nav>
        <span className={styles.greeting}>{greeting}</span>
        <form action={logout}>
          <button type="submit" className="secondary">
            יציאה
          </button>
        </form>
      </header>
      <main className={styles.main}>{children}</main>
    </>
  );
}
