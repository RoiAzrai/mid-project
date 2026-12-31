// The one login screen (M4.1 "Dev login"). It calls no service: the container health check requests it.
// In Cognito mode it also shows the step that an unfinished sign-in is at (lib/login-step.ts).
import type { ReactNode } from "react";

import { Dawn, Logo } from "../../components/Illustrations";
import { QrCode } from "../../components/QrCode";
import { TestTag } from "../../components/TestTag";
import { getConfig } from "../../lib/config";
import { readLoginStep, type LoginStep } from "../../lib/login-step";
import type { LoginError } from "../../lib/messages.he";
import { PASSWORD_RULES } from "../../lib/password-rules";
import { LoginForm } from "./LoginForm";
import { CodeForm, ConnectAppForm, NewPasswordForm } from "./StepForms";
import styles from "./login.module.css";

// Rendered per request, never at build time: the build has no settings (the test tag reads them).
export const dynamic = "force-dynamic";

// Why a sign-in started again (app/login/actions.ts). Anything else in the address is ignored.
const RESTART_ERRORS: LoginError[] = ["step-expired", "locked", "login-unavailable"];

type Screen = { title: string; tagline: string; form: ReactNode };

/** What an authenticator app reads: https://github.com/google/google-authenticator/wiki/Key-Uri-Format */
function appLink(username: string, secret: string): string {
  return `otpauth://totp/TheraBrief:${encodeURIComponent(username)}?secret=${secret}&issuer=TheraBrief`;
}

function screenFor(step: LoginStep | null, error: LoginError | undefined): Screen {
  if (step?.challenge === "NEW_PASSWORD_REQUIRED") {
    return {
      title: "בחירת סיסמה חדשה",
      tagline: "הסיסמה שקיבלת היא זמנית. בחרו סיסמה משלכם.",
      form: <NewPasswordForm rules={PASSWORD_RULES} />,
    };
  }
  if (step?.challenge === "MFA_SETUP" && step.secret) {
    const link = appLink(step.typed, step.secret);
    return {
      title: "חיבור אפליקציית אימות",
      tagline: "סרקו את הקוד באפליקציית אימות, למשל Google Authenticator. בטלפון הזה לחצו על הקישור במקום לסרוק.",
      form: (
        <ConnectAppForm link={link} secret={step.secret}>
          <QrCode value={link} label="קוד QR לחיבור אפליקציית האימות" className={styles.qr} />
        </ConnectAppForm>
      ),
    };
  }
  if (step?.challenge === "SOFTWARE_TOKEN_MFA") {
    return { title: "קוד אימות", tagline: "הזינו את הקוד שמוצג עכשיו באפליקציית האימות.", form: <CodeForm /> };
  }
  return { title: "כניסה", tagline: "סיכום מסודר לפני כל פגישה, וזימון תורים פשוט", form: <LoginForm error={error} /> };
}

export default async function LoginPage({ searchParams }: { searchParams?: Promise<{ error?: string | string[] }> }) {
  const given = getConfig().AUTH_MODE === "cognito" ? (await searchParams)?.error : undefined;
  const at = await readLoginStep();
  const error = RESTART_ERRORS.find((known) => known === given);
  // "expired" also after a server restart, when the browser still has the id of its step.
  const { title, tagline, form } = at === "expired" ? screenFor(null, error ?? "step-expired") : screenFor(at, error);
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
              {title}
            </h1>
            <p className={styles.tagline}>{tagline}</p>
          </div>
          {form}
        </section>
      </main>
      <div className={styles.scene}>
        <p className={styles.headline}>מקום אחד ושקט לכל מה שקורה בקליניקה.</p>
        <Dawn className={styles.art} whole />
      </div>
    </div>
  );
}
