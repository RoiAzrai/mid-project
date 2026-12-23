// Togepy's avatar: a friendly potted sprout. Decoration, so hidden from screen readers. The product's mark
// (Illustrations: Logo) is something else and stays as it is.
import styles from "./TogepySprout.module.css";

const INK = "#2e3b42";

type Props = {
  size: number;
  /** The header and the newest reply only. */
  blink?: boolean;
  /** While Togepy is answering. */
  hop?: boolean;
};

export function TogepySprout({ size, blink = false, hop = false }: Props) {
  return (
    <svg
      aria-hidden="true"
      focusable="false"
      width={size}
      height={size}
      viewBox="0 0 132 132"
      className={[styles.avatar, blink && styles.blink, hop && styles.hop].filter(Boolean).join(" ")}
    >
      <circle cx="66" cy="66" r="66" fill="#2e5566" />
      <g className={styles.character}>
        <path d="M66 56 L66 28" fill="none" stroke="#a9cbb5" strokeWidth="5" strokeLinecap="round" />
        <path d="M66 36 C48 14 30 22 26 28 C38 44 56 46 66 36Z" fill="#8fb3a0" />
        <path d="M66 32 C82 6 104 12 108 18 C98 36 78 42 66 32Z" fill="#a9cbb5" />
        <path d="M29 64 L103 64 L92 110 Q66 122 40 110Z" fill="#e3a887" />
        <rect x="23" y="52" width="86" height="16" rx="6" fill="#f2c4a8" />
        <g className={styles.eyes} fill={INK}>
          <circle cx="53" cy="84" r="5" />
          <circle cx="79" cy="84" r="5" />
        </g>
        <path d="M57 96 Q66 105 75 96" fill="none" stroke={INK} strokeWidth="3.5" strokeLinecap="round" />
      </g>
    </svg>
  );
}
