"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

import { Alert } from "../../../components/Alert";
import { Badge } from "../../../components/Badge";
import { Button } from "../../../components/Button";
import { ConfirmDialog } from "../../../components/ConfirmDialog";
import { EmptyState } from "../../../components/EmptyState";
import { SOURCE_MESSAGES, SOURCE_TEXT, type SourceRow } from "../../../lib/medical-sources";
import { deleteMedicalSourceAction, downloadMedicalSourceAction } from "./actions";
import { UploadForm } from "./UploadForm";
import styles from "./medical-sources.module.css";

/** The list of the clinic's files, with a download and a delete for each. The delete asks first. */
export function SourcesScreen({ rows }: { rows: SourceRow[] }) {
  const router = useRouter();
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [asking, setAsking] = useState<SourceRow | null>(null);
  const [pending, start] = useTransition();
  // Which write is running: the spinner turns on that button only, the others are disabled.
  const [working, setWorking] = useState<{ id: string; kind: "remove" | "download" } | null>(null);

  function remove(row: SourceRow) {
    setAsking(null);
    setNotice(null);
    setError(null);
    setWorking({ id: row.id, kind: "remove" });
    start(async () => {
      const result = await deleteMedicalSourceAction(row.id);
      if (result.ok) setNotice(SOURCE_TEXT.deleted);
      else setError(result.message);
      router.refresh();
    });
  }

  function download(row: SourceRow) {
    setNotice(null);
    setError(null);
    setWorking({ id: row.id, kind: "download" });
    start(async () => {
      // The tab opens inside the click, before the link is asked for: a later open is often blocked.
      const opened = window.open("", "_blank");
      const result = await downloadMedicalSourceAction(row.id);
      if (!result.ok) {
        opened?.close();
        setError(result.message);
        return;
      }
      if (!opened) {
        setError(SOURCE_MESSAGES.popupBlocked);
        return;
      }
      opened.opener = null;
      opened.location.href = result.url;
    });
  }

  return (
    <>
      <UploadForm
        onSaved={(message) => {
          setError(null);
          setNotice(message);
        }}
      />
      {notice && <Alert tone="success">{notice}</Alert>}
      {error && <Alert tone="danger">{error}</Alert>}

      <h2 className={styles.subtitle}>מסמכי המאגר</h2>
      {rows.length === 0 ? (
        <EmptyState>{SOURCE_TEXT.empty}</EmptyState>
      ) : (
        <div className={styles.tableWrap}>
          <table className={styles.table}>
            <caption className={styles.caption}>מסמכי המאגר, {rows.length}</caption>
            <thead>
              <tr>
                <th scope="col">שם הקובץ</th>
                <th scope="col">כותרת</th>
                <th scope="col">גודל</th>
                <th scope="col">הועלה בתאריך</th>
                <th scope="col">הועלה על ידי</th>
                <th scope="col">במאגר</th>
                <th scope="col">
                  <span className={styles.visuallyHidden}>פעולות</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.id}>
                  <td className={styles.cellName}>
                    <bdi dir="ltr">{row.name}</bdi>
                  </td>
                  <td className={styles.cellTitle}>{row.title}</td>
                  <td className={styles.cellExtra}>{row.sizeText}</td>
                  <td className={styles.cellDate}>{row.uploadedText}</td>
                  <td className={styles.cellExtra}>{row.byText}</td>
                  <td className={styles.cellExtra}>
                    <Badge tone="success">{SOURCE_TEXT.inIndex}</Badge>
                  </td>
                  <td className={styles.cellActions}>
                    {/* The flex box is inside the cell: a flex cell no longer lines up with its row. */}
                    <div className={styles.rowActions}>
                      <Button variant="secondary" onClick={() => download(row)} disabled={pending} busy={pending && working?.id === row.id && working.kind === "download"} aria-label={`הורדת ${row.name}`}>
                        הורדה
                      </Button>
                      <Button variant="danger" onClick={() => setAsking(row)} disabled={pending} busy={pending && working?.id === row.id && working.kind === "remove"} aria-label={`מחיקת ${row.name}`}>
                        מחיקה
                      </Button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {asking && (
        <ConfirmDialog
          title="למחוק את המסמך מהמאגר?"
          confirmLabel="מחיקת המסמך"
          onConfirm={() => remove(asking)}
          onBack={() => setAsking(null)}
        >
          <p>
            <bdi dir="ltr">{asking.name}</bdi> ({asking.title}) יוסר מהמאגר.
          </p>
          <p>העוזר האישי וההכנה לפגישה יפסיקו להשתמש בו. סיכומים שנשמרו כבר יישארו עם ההפניות שלהם.</p>
        </ConfirmDialog>
      )}
    </>
  );
}
