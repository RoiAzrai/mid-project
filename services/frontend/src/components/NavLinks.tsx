"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

import { currentHref, type NavItem } from "../lib/nav";
import styles from "./Shell.module.css";

/** The open screen is marked for screen readers (aria-current) and with a bar. */
export function NavLinks({ label, links }: { label: string; links: NavItem[] }) {
  const current = currentHref(usePathname() ?? "", links);
  return (
    <nav aria-label={label}>
      <ul className={styles.links}>
        {links.map((link) => (
          <li key={link.href}>
            <Link href={link.href} aria-current={link.href === current ? "page" : undefined} className={styles.link}>
              {link.text}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}
