import type { ReactNode } from "react";

import { logout } from "../app/login/actions";
import type { NavItem } from "../lib/nav";
import { Button } from "./Button";
import { Logo } from "./Illustrations";
import { TestTag } from "./TestTag";
import { NavLinks } from "./NavLinks";
import { initials } from "./PatientAvatar";
import styles from "./Shell.module.css";

type Props = {
  label: string;
  links: NavItem[];
  displayName: string;
  footer?: ReactNode;
  children: ReactNode;
};

/**
 * The sign-out form: one icon-only secondary button, the same server action as before. The shell draws it twice
 * (top bar on wide screens, header row on narrow ones) and CSS shows one, so the other is out of the accessibility tree too.
 */
function Logout({ className }: { className: string }) {
  return (
    <form action={logout} className={className}>
      <Button type="submit" variant="secondary" className={styles.logoutButton} aria-label="יציאה" title="יציאה">
        <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
          <path d="M15 4h4v16h-4M9 8l-4 4 4 4M5 12h10" />
        </svg>
      </Button>
    </form>
  );
}

/** The frame of every signed-in screen: sidebar on the right (a top bar on narrow screens), who is signed in, logout. */
export function AppShell({ label, links, displayName, footer, children }: Props) {
  return (
    <div className={styles.page}>
      {/* First in the tab order, shown only when it has the focus. */}
      <a className={styles.skip} href="#main-content">
        דילוג לתוכן הראשי
      </a>
      <TestTag />
      <div className={styles.frame}>
        <div className={styles.sidebar}>
          <span className={styles.brand}>
            <Logo />
            <bdi dir="ltr">TheraBrief</bdi>
          </span>
          <NavLinks label={label} links={links} />
          <Logout className={styles.logoutHeader} />
        </div>
        <div className={styles.content}>
          <header className={styles.bar}>
            <span className={styles.user}>
              <span className={styles.initials} aria-hidden="true">
                {initials(displayName)}
              </span>
              {displayName}
            </span>
            <Logout className={styles.logoutBar} />
          </header>
          <main id="main-content" tabIndex={-1} className={styles.main}>
            {children}
          </main>
          {footer && <footer className={styles.footer}>{footer}</footer>}
        </div>
      </div>
    </div>
  );
}
