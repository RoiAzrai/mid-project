"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useId, useRef, useState } from "react";

import { currentHref, type NavItem } from "../lib/nav";
import styles from "./Shell.module.css";

/**
 * The open screen is marked for screen readers (aria-current) and with a bar. Items with a section are listed
 * under its heading, a button that opens and closes them. A section opens by itself when the open screen is in it.
 * On a phone (below 52rem) the whole list is a panel behind a "תפריט" button: closed at first, closed again by
 * a chosen link, a tap outside it or Escape. A link only navigates: nothing here signs the user out. On wide screens the button is not shown and the list is always there.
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
  const panelId = `${baseId}-menu`;
  const [menuOpen, setMenuOpen] = useState(false);
  const menuButton = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  // A tap outside the button and the list closes the list. On "click", not on touch start: the page must not move
  // before the tap lands, or it would land on whatever slid under the finger. The tap itself is not stopped.
  useEffect(() => {
    if (!menuOpen) return;
    const onClick = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (target && (menuButton.current?.contains(target) || panel.current?.contains(target))) return;
      setMenuOpen(false);
    };
    document.addEventListener("click", onClick);
    return () => document.removeEventListener("click", onClick);
  }, [menuOpen]);
  useEffect(() => {
    if (!menuOpen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setMenuOpen(false);
      menuButton.current?.focus();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [menuOpen]);
  return (
    <>
      <button
        ref={menuButton}
        type="button"
        className={styles.menuButton}
        aria-expanded={menuOpen}
        aria-controls={panelId}
        onClick={() => setMenuOpen((open) => !open)}
      >
        <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true" focusable="false">
          <path d="M4 7h16M4 12h16M4 17h16" />
        </svg>
        תפריט
      </button>
      <div ref={panel} id={panelId} className={styles.panel} data-open={menuOpen}>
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
                        <Link href={link.href} aria-current={link.href === current ? "page" : undefined} className={styles.link} onClick={() => setMenuOpen(false)}>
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
      </div>
    </>
  );
}
