import styles from "./PatientAvatar.module.css";

export type PatientGender = "female" | "male";

const LABELS = { female: "מטופלת", male: "מטופל", unknown: "מטופל/ת" } as const;

// A generic person: a head and shoulders. The female silhouette adds hair behind the head.
const HAIR = "M13.5 15.5C13.5 9.5 16.5 8 20 8s6.5 1.5 6.5 7.5L27 22H13z";
const HEAD = "M20 8.5a6.5 6.5 0 1 0 0 13 6.5 6.5 0 1 0 0-13z";
const SHOULDERS = "M8 34c0-7 5-11 12-11s12 4 12 11z";

/** A neutral person in a soft circle. The tint and the label say the gender; the silhouette only decorates. */
export function PatientAvatar({ gender, size = "md" }: { gender?: PatientGender | null; size?: "sm" | "md" }) {
  const kind = gender ?? "unknown";
  return (
    <span role="img" aria-label={LABELS[kind]} className={`${styles.avatar} ${styles[size]} ${styles[kind]}`}>
      <svg viewBox="0 0 40 40" aria-hidden="true" focusable="false">
        {gender === "female" && <path className={styles.hair} d={HAIR} />}
        <path d={HEAD} />
        <path d={SHOULDERS} />
      </svg>
    </span>
  );
}
