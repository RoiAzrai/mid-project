"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

import { Alert } from "../../../components/Alert";
import { Button } from "../../../components/Button";
import { Field } from "../../../components/Field";
import { newSourceProblem, SOURCE_ACCEPT, SOURCE_HINT, SOURCE_MESSAGES, SOURCE_TEXT, sourceTooLarge } from "../../../lib/medical-sources";
import { createMedicalSourceAction, finishMedicalSourceAction } from "./actions";
import styles from "./medical-sources.module.css";

/**
 * One new file. The browser checks it, sends it to S3 with the form the service issued, then tells the
 * service it is there: the service keeps it only if the assistant's set still loads with it.
 */
export function UploadForm({ onSaved }: { onSaved: (message: string) => void }) {
  const router = useRouter();
  const [file, setFile] = useState<File | null>(null);
  const [title, setTitle] = useState("");
  const [version, setVersion] = useState("1.0");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  function send() {
    const problem = newSourceProblem({ name: file?.name ?? "", title, version, size: file?.size ?? 0 });
    if (problem !== null || file === null) return setError(problem ?? SOURCE_MESSAGES.noFile);
    setError(null);
    // A transition, so a 401 from any step reaches Next's redirect to /login.
    start(async () => {
      const created = await createMedicalSourceAction({ name: file.name, title, version, size: file.size });
      if (!created.ok) return setError(created.message);

      const body = new FormData();
      for (const [name, value] of Object.entries(created.fields)) body.append(name, value);
      body.append("file", file); // S3 ignores any field after the file
      let response: Response;
      try {
        response = await fetch(created.url, { method: "POST", body });
      } catch {
        return setError(SOURCE_MESSAGES.uploadFailed);
      }
      if (!response.ok) {
        const tooLarge = (await response.text().catch(() => "")).includes("<Code>EntityTooLarge</Code>");
        return setError(tooLarge ? sourceTooLarge(file.name) : SOURCE_MESSAGES.uploadFailed);
      }

      const finished = await finishMedicalSourceAction(created.id);
      if (!finished.ok) return setError(finished.message);
      setFile(null);
      setTitle("");
      setVersion("1.0");
      onSaved(SOURCE_TEXT.saved);
      router.refresh();
    });
  }

  return (
    <section className={styles.upload} aria-labelledby="medical-source-upload-title">
      <h2 id="medical-source-upload-title" className={styles.subtitle}>
        העלאת מסמך חדש
      </h2>
      <div className={styles.uploadGrid}>
        <label className={styles.fileField}>
          <span className={styles.label}>{SOURCE_TEXT.file}</span>
          <input
            type="file"
            accept={SOURCE_ACCEPT}
            disabled={pending}
            onChange={(event) => setFile(event.target.files?.[0] ?? null)}
          />
        </label>
        <Field id="medical-source-title" label={SOURCE_TEXT.title} value={title} disabled={pending} onChange={(event) => setTitle(event.target.value)} />
        <Field id="medical-source-version" label={SOURCE_TEXT.version} value={version} disabled={pending} onChange={(event) => setVersion(event.target.value)} />
      </div>
      <details className={styles.hint}>
        <summary>{SOURCE_HINT.summary}</summary>
        <p>{SOURCE_HINT.rule}</p>
        <pre dir="ltr" className={styles.example}>
          {SOURCE_HINT.example.join("\n")}
        </pre>
      </details>
      {error && <Alert tone="danger">{error}</Alert>}
      <div className={styles.uploadAction}>
        <Button onClick={send} disabled={pending} aria-busy={pending}>
          {pending ? SOURCE_TEXT.uploading : SOURCE_TEXT.upload}
        </Button>
      </div>
    </section>
  );
}
