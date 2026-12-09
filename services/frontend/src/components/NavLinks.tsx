"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

import { currentHref, type NavItem } from "../lib/nav";
import styles from "./Shell.module.css";

/** The open screen is marked for screen readers (aria-current) and with a bar. Items with a section are listed under its heading. */
export function NavLinks({ label, links }: { label: string; links: NavItem[] }) {
  const current = currentHref(usePathname() ?? "", links);
  const groups = links.reduce<{ section?: string; items: NavItem[] }[]>((all, link) => {
    const last = all[all.length - 1];
    if (last && last.section === link.section) last.items.push(link);
    else all.push({ section: link.section, items: [link] });
    return all;
  }, []);
  return (
    <nav aria-label={label}>
      {groups.map((group) => (
        <div key={group.items[0].href} className={styles.group}>
          {group.section && <p className={styles.section}>{group.section}</p>}
          <ul className={styles.links}>
            {group.items.map((link) => (
              <li key={link.href}>
                <Link href={link.href} aria-current={link.href === current ? "page" : undefined} className={styles.link}>
                  {link.text}
                </Link>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </nav>
  );
}
