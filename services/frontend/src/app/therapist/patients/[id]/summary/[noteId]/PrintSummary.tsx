"use client";

import { Button } from "../../../../../../components/Button";

/** Opens the browser's print dialog, where the summary is saved as a PDF. */
export function PrintSummary() {
  return <Button onClick={() => window.print()}>הדפסה או שמירה כ-PDF</Button>;
}
