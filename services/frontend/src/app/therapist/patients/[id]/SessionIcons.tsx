// The two icons on a closed appointment row. Inline SVG, one shape per state, so the states differ without color.
import { CONSENT_LABEL, type ConsentState, RECORDING_LABEL } from "../../../../lib/recordings";
import styles from "./patient.module.css";

/** A microphone: filled when there is a recording, outlined and crossed out when there is none. */
export function RecordingIcon({ recorded }: { recorded: boolean }) {
  const label = recorded ? RECORDING_LABEL.yes : RECORDING_LABEL.no;
  return (
    <svg role="img" aria-label={label} viewBox="0 0 24 24" focusable="false" className={`${styles.icon} ${recorded ? styles.recorded : styles.unrecorded}`}>
      <title>{label}</title>
      <rect x="9" y="3" width="6" height="11" rx="3" fill={recorded ? "currentColor" : "none"} stroke="currentColor" strokeWidth="2" />
      <path d="M5 11a7 7 0 0 0 14 0M12 18v3M9 21h6" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
      {!recorded && <path d="M4 4l16 16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />}
    </svg>
  );
}

const CONSENT_CLASS: Record<ConsentState, string> = {
  none: styles.consentNone,
  therapist: styles.consentPartial,
  patient: styles.consentPartial,
  both: styles.consentBoth,
};

/** Outline: no consent. Half filled: one side. Filled with a check mark: both sides. */
export function ConsentIcon({ state }: { state: ConsentState }) {
  const label = CONSENT_LABEL[state];
  return (
    <svg role="img" aria-label={label} viewBox="0 0 24 24" focusable="false" className={`${styles.icon} ${CONSENT_CLASS[state]}`}>
      <title>{label}</title>
      <circle cx="12" cy="12" r="8" fill={state === "both" ? "currentColor" : "none"} stroke="currentColor" strokeWidth="2" />
      {state === "therapist" || state === "patient" ? <path d="M12 4a8 8 0 0 1 0 16z" fill="currentColor" /> : null}
      {state === "both" && <path className={styles.tick} d="M8 12.5l2.5 2.5L16 9.5" fill="none" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />}
    </svg>
  );
}
