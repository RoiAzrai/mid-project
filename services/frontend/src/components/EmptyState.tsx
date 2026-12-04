import styles from "./ui.module.css";

export function EmptyState({ children }: { children: string }) {
  return <p className={styles.empty}>{children}</p>;
}
