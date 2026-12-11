"use client";

import Link from "next/link";
import { useState } from "react";

import { PatientAvatar, type PatientGender } from "../../../components/PatientAvatar";
import styles from "./patients.module.css";

type Row = { id: string; name: string; gender: PatientGender | null };

export const SEARCH_LABEL = "חיפוש לפי שם";
export const NO_MATCH = "לא נמצאו מטופלים בשם הזה.";

/** The names, narrowed by what is typed. Filtered here only: the search is never sent anywhere. */
export function PatientList({ patients }: { patients: Row[] }) {
  const [query, setQuery] = useState("");
  const wanted = query.trim().toLocaleLowerCase("he");
  const shown = patients.filter((patient) => patient.name.toLocaleLowerCase("he").includes(wanted));
  return (
    <>
      <input
        type="search"
        className={styles.search}
        aria-label={SEARCH_LABEL}
        placeholder={SEARCH_LABEL}
        dir="auto"
        autoComplete="off"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
      />
      {/* Always on the page, so a screen reader hears that nothing matched. */}
      <p role="status" className={styles.noMatch}>
        {shown.length === 0 ? NO_MATCH : ""}
      </p>
      <ul className={styles.list}>
        {shown.map((patient) => (
          <li key={patient.id} className={styles.item}>
            <Link className={styles.link} href={`/therapist/patients/${encodeURIComponent(patient.id)}`}>
              <PatientAvatar gender={patient.gender} name={patient.name} />
              <bdi>{patient.name}</bdi>
            </Link>
          </li>
        ))}
      </ul>
    </>
  );
}
