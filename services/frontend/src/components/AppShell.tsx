import type { ReactNode } from "react";

import { logout } from "../app/login/actions";
import type { NavItem } from "../lib/nav";
import { Button } from "./Button";
import { DevBand } from "./DevBand";
import { NavLinks } from "./NavLinks";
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
      <DevBand />
      <div className={styles.frame}>
        <div className={styles.sidebar}>
          <span className={styles.brand}>TheraBrief</span>
          <NavLinks label={label} links={links} />
        </div>
        <div className={styles.content}>
          <header className={styles.bar}>
            <span className={styles.user}>{displayName}</span>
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
