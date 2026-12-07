// A new note for one patient. Clinical text: never logged, never cached, never in the URL or metadata.
import { Alert } from "../../../../../components/Alert";
import { getPatient } from "../../../../../lib/api/records";
import { loadPatient } from "../load-patient";
import styles from "../patient.module.css";
import { NoteForm } from "./NoteForm";

export const dynamic = "force-dynamic";

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const loaded = await loadPatient(id, async (token) => ({ name: (await getPatient(token, id)).display_name }));

  if ("error" in loaded) return <Alert tone="danger">{loaded.error}</Alert>;

  return (
    <section className={styles.card} aria-labelledby="new-note-title">
      <h1 id="new-note-title">סיכום חדש</h1>
      <p className={styles.subtitle}>
        <bdi>{loaded.name}</bdi>
      </p>
      <NoteForm key={id} patientId={id} />
    </section>
  );
}
