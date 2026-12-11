import styles from "./PatientAvatar.module.css";

export type PatientGender = "female" | "male";

const LABELS = { female: "מטופלת", male: "מטופל", unknown: "מטופל/ת" } as const;

// A generic person: a head and shoulders. The female silhouette adds hair behind the head.
const HAIR = "M13.5 15.5C13.5 9.5 16.5 8 20 8s6.5 1.5 6.5 7.5L27 22H13z";
const HEAD = "M20 8.5a6.5 6.5 0 1 0 0 13 6.5 6.5 0 1 0 0-13z";
const SHOULDERS = "M8 34c0-7 5-11 12-11s12 4 12 11z";

/** The first letter of the first two words: "אלון מזרחי" gives "אמ". */
export const initials = (name: string) =>
  name
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((word) => Array.from(word)[0] ?? "")
    .join("");

type Props = { gender?: PatientGender | null; size?: "sm" | "md"; name?: string };

/** Initials (or, with no name, a neutral person) in a soft shape. The tint and the label say the gender. */
export function PatientAvatar({ gender, size = "md", name }: Props) {
  const kind = gender ?? "unknown";
  return (
    <span role="img" aria-label={LABELS[kind]} className={`${styles.avatar} ${styles[size]} ${styles[kind]}`}>
      {name ? (
        <span className={styles.initials} aria-hidden="true">
          {initials(name)}
        </span>
      ) : (
        <svg viewBox="0 0 40 40" aria-hidden="true" focusable="false">
          {gender === "female" && <path className={styles.hair} d={HAIR} />}
          <path d={HEAD} />
          <path d={SHOULDERS} />
        </svg>
      )}
    </span>
  );
}
