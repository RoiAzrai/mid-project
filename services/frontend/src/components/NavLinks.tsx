"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useId, useState } from "react";

import { currentHref, type NavItem } from "../lib/nav";
import styles from "./Shell.module.css";

/**
 * The open screen is marked for screen readers (aria-current) and with a bar. Items with a section are listed
 * under its heading, a button that opens and closes them. A section opens by itself when the open screen is in it.
 */
export function NavLinks({ label, links }: { label: string; links: NavItem[] }) {
  const current = currentHref(usePathname() ?? "", links);
  const currentSection = links.find((link) => link.href === current)?.section;
  // The user's own choice per section; until there is one, the section is open only on its own screens.
  const [toggled, setToggled] = useState<Record<string, boolean>>({});
  const groups = links.reduce<{ section?: string; items: NavItem[] }[]>((all, link) => {
    const last = all[all.length - 1];
    if (last && last.section === link.section) last.items.push(link);
    else all.push({ section: link.section, items: [link] });
    return all;
  }, []);
  const baseId = useId();
  return (
    <nav aria-label={label}>
      {groups.map((group, index) => {
        const id = `${baseId}-${index}`;
        const section = group.section;
        const open = section === undefined ? true : (toggled[section] ?? section === currentSection);
        return (
          <div key={group.items[0].href} className={styles.group}>
            {section !== undefined && (
              <button
                type="button"
                className={styles.section}
                aria-expanded={open}
                aria-controls={id}
                onClick={() => setToggled((previous) => ({ ...previous, [section]: !open }))}
              >
                <span>{section}</span>
                <svg
                  className={open ? styles.chevron : `${styles.chevron} ${styles.chevronClosed}`}
                  viewBox="0 0 12 12"
                  aria-hidden="true"
                  focusable="false"
                >
                  <path d="M3 4.5 6 7.5 9 4.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              </button>
            )}
            {open && (
              <ul id={id} className={styles.links}>
                {group.items.map((link) => (
                  <li key={link.href}>
                    <Link href={link.href} aria-current={link.href === current ? "page" : undefined} className={styles.link}>
                      {link.text}
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </div>
        );
      })}
    </nav>
  );
}
