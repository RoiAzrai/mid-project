import type { ReactNode } from "react";

import { logout } from "../app/login/actions";
import { Button } from "./Button";
import { DevBand } from "./DevBand";
import { NavLinks, type NavLink } from "./NavLinks";
import styles from "./Shell.module.css";

type Props = {
  label: string;
  links: NavLink[];
  user: ReactNode;
  footer?: ReactNode;
  children: ReactNode;
};

/** The frame of every signed-in screen: who is signed in, navigation, logout. */
export function AppShell({ label, links, user, footer, children }: Props) {
  return (
    <div className={styles.page}>
      <DevBand />
      <header className={styles.bar}>
        <span className={styles.brand}>TheraBrief</span>
        <NavLinks label={label} links={links} />
        <span className={styles.user}>{user}</span>
        <form action={logout}>
          <Button type="submit" variant="quiet">
            יציאה
          </Button>
        </form>
      </header>
      <main className={styles.main}>{children}</main>
      {footer && <footer className={styles.footer}>{footer}</footer>}
    </div>
  );
}
