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
        </div>
        <div className={styles.content}>
          <header className={styles.bar}>
            <span className={styles.user}>
              <span className={styles.initials} aria-hidden="true">
                {initials(displayName)}
              </span>
              {displayName}
            </span>
            <form action={logout}>
              <Button type="submit" variant="quiet">
                יציאה
              </Button>
            </form>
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
