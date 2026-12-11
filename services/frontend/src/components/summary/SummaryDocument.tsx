// The printed page of one summary. Shared by the therapist's and the patient's print pages.
import type { SummaryDocumentData } from "../../lib/summary-print";
import { Logo } from "../Illustrations";
import styles from "./summary.module.css";

export function SummaryDocument({ doc }: { doc: SummaryDocumentData }) {
  return (
    <article className={styles.doc} aria-labelledby="summary-title">
      <header className={styles.band}>
        <div className={styles.brand}>
          <span className={styles.brandLeft}>
            <Logo />
            <span className={styles.brandName}>TheraBrief</span>
          </span>
          {doc.badge && <span className={styles.chip}>{doc.badge}</span>}
        </div>
        <h1 id="summary-title" className={styles.title}>
          סיכום פגישה
        </h1>
      </header>

      {doc.details.length > 0 && (
        <dl className={styles.details}>
          {doc.details.map((row) => (
            <div key={row.label}>
              <dt>{row.label}</dt>
              <dd>{row.ltr ? <bdi dir="ltr">{row.value}</bdi> : row.value}</dd>
            </div>
          ))}
        </dl>
      )}

      {doc.paragraphs.length > 0 && (
        <section className={styles.section} aria-labelledby="summary-text">
          <h2 id="summary-text">סיכום</h2>
          {doc.paragraphs.map((line, at) => (
            <p key={at} dir="auto">
              {line}
            </p>
          ))}
        </section>
      )}

      {doc.tasks.length > 0 && (
        <section className={styles.section} aria-labelledby="summary-tasks">
          <h2 id="summary-tasks">משימות להמשך</h2>
          <ul>
            {doc.tasks.map((task, at) => (
              <li key={at} dir="auto">
                {task}
              </li>
            ))}
          </ul>
        </section>
      )}

      {doc.aiLine && <p className={styles.aiLine}>{doc.aiLine}</p>}

      {doc.signature && (
        <p className={styles.signature}>
          המטפל/ת: <span>{doc.signature}</span>
        </p>
      )}
      <footer className={styles.footer}>נתוני דמה בלבד</footer>
    </article>
  );
}
