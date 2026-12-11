// The therapist's patients: names only, each a link to that patient. Names are never logged.
import Link from "next/link";

import { Alert } from "../../../components/Alert";
import { PatientAvatar } from "../../../components/PatientAvatar";
import { EmptyState } from "../../../components/EmptyState";
import { ApiError } from "../../../lib/api/client";
import { listPatients } from "../../../lib/api/records";
import type { Patient } from "../../../lib/api/schemas";
import { withSession } from "../../../lib/session";
import styles from "./patients.module.css";

export const dynamic = "force-dynamic";

export default async function Page() {
  // null means the list could not be loaded.
  const patients = await withSession("therapist", async (session): Promise<Patient[] | null> => {
    try {
      // The service gives no creation time, so the order is by name.
      return (await listPatients(session.token)).sort((a, b) => a.display_name.localeCompare(b.display_name, "he"));
    } catch (error) {
      if (error instanceof ApiError && error.kind !== "unauthorized") return null;
      throw error; // a 401 goes to /login
    }
  });

  return (
    <section className={styles.card} aria-labelledby="patients-title">
      <header className={styles.head}>
        <h1 id="patients-title">מטופלים וסיכומים</h1>
      </header>
      {patients === null ? (
        <Alert tone="danger">לא הצלחנו לטעון את רשימת המטופלים. נסו שוב בעוד רגע.</Alert>
      ) : patients.length === 0 ? (
        <EmptyState>אין מטופלים עדיין</EmptyState>
      ) : (
        <ul className={styles.list}>
          {patients.map((patient) => (
            <li key={patient.patient_id} className={styles.item}>
              <Link className={styles.link} href={`/therapist/patients/${encodeURIComponent(patient.patient_id)}`}>
                <PatientAvatar gender={patient.gender} />
                <bdi>{patient.display_name}</bdi>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
