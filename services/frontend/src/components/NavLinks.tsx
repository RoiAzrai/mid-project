"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

import styles from "./Shell.module.css";

export type NavLink = { href: string; text: string };

/** The current screen is marked for screen readers (aria-current) and with an underline. */
export function NavLinks({ label, links }: { label: string; links: NavLink[] }) {
  const path = usePathname();
  return (
    <nav aria-label={label}>
      <ul className={styles.links}>
        {links.map((link) => {
          const current = path === link.href || path.startsWith(`${link.href}/`);
          return (
            <li key={link.href}>
              <Link href={link.href} aria-current={current ? "page" : undefined} className={styles.link}>
                {link.text}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
