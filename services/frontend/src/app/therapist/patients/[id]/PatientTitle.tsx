"use client";

import { PatientAvatar, type PatientGender } from "../../../../components/PatientAvatar";
import styles from "./patient.module.css";

export const PATIENT_TITLE_ID = "patient-title";

// Set by the new-note screen just before it navigates back: the button that saved is gone by then.
let focusWanted = false;
export const focusTitleOnArrival = () => {
  focusWanted = true;
};

/** The patient's avatar and name. Focusable by script, so a closed dialog has somewhere to return to. */
export function PatientTitle({ name, gender }: { name: string; gender: PatientGender | null }) {
  return (
    <div className={styles.nameRow}>
      <PatientAvatar gender={gender} name={name} />
      <h1
        id={PATIENT_TITLE_ID}
        tabIndex={-1}
        className={styles.name}
        ref={(node) => {
          if (!node || !focusWanted) return;
          focusWanted = false;
          node.focus();
        }}
      >
        <bdi>{name}</bdi>
      </h1>
    </div>
  );
}
