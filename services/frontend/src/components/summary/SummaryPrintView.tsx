// A printable summary page: a toolbar (not printed) with a way back and the print button, then the document.
import Link from "next/link";

import type { SummaryDocumentData } from "../../lib/summary-print";
import { PrintSummary } from "./PrintSummary";
import { SummaryDocument } from "./SummaryDocument";
import styles from "./summary.module.css";

export function SummaryPrintView({ backHref, backLabel, doc }: { backHref: string; backLabel: string; doc: SummaryDocumentData }) {
  return (
    <>
      <div className={styles.toolbar}>
        <Link href={backHref}>{backLabel}</Link>
        <PrintSummary />
      </div>
      <SummaryDocument doc={doc} />
    </>
  );
}
