// The one login screen (M4.1 "Dev login"). It calls no service: the container health check requests it.
import { DevBand } from "../../components/DevBand";
import { Panel } from "../../components/Panel";
import { LoginForm } from "./LoginForm";
import styles from "./login.module.css";

// Rendered per request, never at build time: the build has no settings (the dev band reads them).
export const dynamic = "force-dynamic";

export default function LoginPage() {
  return (
    <div className={styles.page}>
      <DevBand />
      <main className={styles.main}>
        <div className={styles.intro}>
          <h1 className={styles.wordmark}>TheraBrief</h1>
          <p className={styles.tagline}>סיכום מסודר לפני כל פגישה, וזימון תורים פשוט</p>
        </div>
        <Panel aria-labelledby="login-title" className={styles.panel}>
          <h2 id="login-title" className={styles.title}>
            כניסה
          </h2>
          <LoginForm />
        </Panel>
      </main>
    </div>
  );
}
