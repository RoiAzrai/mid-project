import { Button } from "./Button";
import styles from "./ChevronToggle.module.css";

type Props = {
  open: boolean;
  onToggle: () => void;
  /** The region it opens: aria-controls points to its id. */
  controls: string;
  /** The accessible name, which says which row it belongs to. */
  label: string;
  title?: string;
};

/** An icon-only secondary button with a chevron that turns up when the region is open. */
export function ChevronToggle({ open, onToggle, controls, label, title }: Props) {
  return (
    <Button variant="secondary" className={styles.toggle} onClick={onToggle} aria-expanded={open} aria-controls={controls} aria-label={label} title={title ?? label}>
      <svg className={styles.chevron} width="20" height="20" viewBox="0 0 20 20" fill="none" aria-hidden="true" focusable="false">
        <path d="M5 8l5 5 5-5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    </Button>
  );
}
