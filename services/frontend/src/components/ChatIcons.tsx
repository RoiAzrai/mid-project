/** Small outline icons for the assistant chat (24x24, stroke 2, Tabler style). Decorative: the link around one carries the name. */
/** 22px was the size; 15% smaller was 18.7px; another 20% smaller is 14.96px. The button around it is 20% smaller too (assistant.module.css .miniAction). */
export const ICON_SIZE = 18.7 * 0.8;
const props = {
  viewBox: "0 0 24 24",
  width: ICON_SIZE,
  height: ICON_SIZE,
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 2,
  strokeLinecap: "round",
  strokeLinejoin: "round",
  "aria-hidden": true,
  focusable: false,
} as const;

/** The patient's page: a person. */
export function PatientPageIcon() {
  return (
    <svg {...props}>
      <path d="M8 7a4 4 0 1 0 8 0a4 4 0 0 0 -8 0" />
      <path d="M6 21v-2a4 4 0 0 1 4 -4h4a4 4 0 0 1 4 4v2" />
    </svg>
  );
}

/** A pre-session brief: a clipboard with lines. */
export function BriefIcon() {
  return (
    <svg {...props}>
      <path d="M9 5h-2a2 2 0 0 0 -2 2v12a2 2 0 0 0 2 2h10a2 2 0 0 0 2 -2v-12a2 2 0 0 0 -2 -2h-2" />
      <path d="M9 3m0 2a2 2 0 0 1 2 -2h2a2 2 0 0 1 2 2v0a2 2 0 0 1 -2 2h-2a2 2 0 0 1 -2 -2z" />
      <path d="M9 12h6" />
      <path d="M9 16h6" />
    </svg>
  );
}
