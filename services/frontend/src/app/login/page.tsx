// The one login screen (M4.1 "Dev login"). It calls no service: the container health check requests it.
import { Dawn, Logo } from "../../components/Illustrations";
import { TestTag } from "../../components/TestTag";
import { LoginForm } from "./LoginForm";
import styles from "./login.module.css";

// Rendered per request, never at build time: the build has no settings (the test tag reads them).
export const dynamic = "force-dynamic";

export default function LoginPage() {
  return (
    <div className={styles.page}>
      <TestTag />
      <main className={styles.main}>
        <section className={styles.entry} aria-labelledby="login-title">
          <p className={styles.brand}>
            <Logo size={48} />
            <bdi dir="ltr">TheraBrief</bdi>
          </p>
          <div className={styles.intro}>
            <h1 id="login-title" className={styles.title}>
              כניסה
            </h1>
            <p className={styles.tagline}>סיכום מסודר לפני כל פגישה, וזימון תורים פשוט</p>
          </div>
          <LoginForm />
        </section>
      </main>
      <div className={styles.scene}>
        <p className={styles.headline}>מקום אחד ושקט לכל מה שקורה בקליניקה.</p>
        <Dawn className={styles.art} whole />
      </div>
    </div>
  );
}
