"use client";

import { useRef, useState } from "react";
import { flushSync } from "react-dom";

import { Alert } from "../Alert";
import { Button, type ButtonVariant } from "../Button";
import { renderSummaryPdf, saveBlob } from "../../lib/summary-pdf";
import type { SummaryDocumentData, SummaryDownload } from "../../lib/summary-print";
import { SummaryDocument } from "./SummaryDocument";
import styles from "./DownloadSummaryButton.module.css";

export const DOWNLOAD_MESSAGES = { busy: "מכין קובץ…", failed: "לא הצלחנו ליצור את הקובץ. נסו שוב." } as const;

type Props = { ariaLabel: string; variant?: ButtonVariant; load: () => Promise<SummaryDownload> };

/**
 * One "הורדה" button. On click it asks the server for the summary, draws it off screen as the print
 * page did, and saves the PDF. No navigation and no print dialog.
 */
export function DownloadSummaryButton({ ariaLabel, variant = "secondary", load }: Props) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [doc, setDoc] = useState<SummaryDocumentData | null>(null);
  const page = useRef<HTMLDivElement>(null);

  async function download() {
    setBusy(true);
    setError(null);
    try {
      const result = await load();
      if (!result.ok) {
        setError(result.message);
        return;
      }
      // Drawn now, so the page is in the DOM before it is converted.
      flushSync(() => setDoc(result.doc));
      // The document itself, not its off-screen wrapper: the wrapper's own position would be copied into the picture.
      saveBlob(result.fileName, await renderSummaryPdf(page.current?.firstElementChild as HTMLElement));
    } catch {
      setError(DOWNLOAD_MESSAGES.failed);
    } finally {
      flushSync(() => setDoc(null));
      setBusy(false);
    }
  }

  return (
    <>
      <Button variant={variant} onClick={download} disabled={busy} aria-busy={busy} aria-label={ariaLabel}>
        {busy ? DOWNLOAD_MESSAGES.busy : "הורדה"}
      </Button>
      {error && <Alert>{error}</Alert>}
      {/* Never shown: the summary is drawn here only while a file is made. */}
      <div ref={page} aria-hidden="true" className={styles.page}>
        {doc && <SummaryDocument doc={doc} />}
      </div>
    </>
  );
}
