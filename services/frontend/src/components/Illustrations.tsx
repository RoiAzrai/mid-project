// The brand's flat landscapes: no people, palette only. Decoration, so hidden from screen readers.
// One scene per screen, behind or beside text, never inside a table or list.

const PEACH = "#F4C7A6";
const PEACH_TINT = "#FCE8D8";
const PAPER = "#FBF5EC";
const MIST = "#DCE7EA";
const HILL = "#A9C3B8";
const SAGE = "#8DB0A3";
const SAGE_DEEP = "#3F6B5E";
const TIDE = "#2E5363";

const art = { "aria-hidden": true, focusable: false } as const;

function Bird({ x, y, size = 1 }: { x: number; y: number; size?: number }) {
  return (
    <path
      d="M-10 -5 0 3 10 -5"
      transform={`translate(${x} ${y}) scale(${size})`}
      fill="none"
      stroke={TIDE}
      strokeWidth="3.5"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  );
}

/** A stem with three leaves, its foot at (x, y). */
function Sprig({ x, y, size = 1 }: { x: number; y: number; size?: number }) {
  return (
    <g transform={`translate(${x} ${y}) scale(${size})`}>
      <path d="M0 0C-3 -45 3 -90 20 -140" fill="none" stroke={TIDE} strokeWidth="5" strokeLinecap="round" />
      <path d="M17 -130c-9-16-4-33 12-40 8 16 4 32-12 40z" fill={SAGE_DEEP} />
      <path d="M5 -96c-14 6-32 0-40-18 18-8 33 0 40 18z" fill={SAGE} />
      <path d="M1 -58c10-18 27-26 46-20-8 18-26 26-46 20z" fill={SAGE} />
      <path d="M-1 -22c-16 4-33-4-40-24 20-5 35 5 40 24z" fill={SAGE_DEEP} />
    </g>
  );
}

/**
 * The wide greeting scene: a low sun, three hills, sprigs at the edges. `whole` shows all of it at the
 * bottom of a tall box (whose own colour must be the sky's); otherwise it fills the box and is cropped.
 */
export function Dawn({ className, whole = false }: { className?: string; whole?: boolean }) {
  return (
    <svg {...art} className={className} viewBox="0 0 640 360" preserveAspectRatio={whole ? "xMidYMax meet" : "xMidYMax slice"}>
      <rect width="640" height="360" fill={PEACH_TINT} />
      <circle cx="440" cy="205" r="82" fill={PEACH} />
      <Bird x={418} y={118} />
      <Bird x={394} y={142} size={1.2} />
      <path d="M0 262C80 222 170 232 280 228S420 196 520 206s90 2 120-6V360H0z" fill={MIST} />
      <path d="M0 302C110 270 210 282 320 280s170-34 320-18v98H0z" fill={HILL} />
      <path d="M0 334c160-14 270 8 420 0s160-12 220-14v40H0z" fill={TIDE} />
      <Sprig x={78} y={330} size={1.05} />
      <g transform="translate(586 340)">
        <path d="M0 0c4-30 0-62-12-92" fill="none" stroke={PAPER} strokeWidth="4" strokeLinecap="round" />
        <path d="M-12 -88c4-16 18-24 34-20-4 16-18 24-34 20z" fill={PAPER} />
        <path d="M-3 -58c-16 4-30-4-36-18 16-6 30 2 36 18z" fill={PEACH} />
        <path d="M1 -26c6-16 20-22 36-18-6 16-20 22-36 18z" fill={PAPER} />
      </g>
    </svg>
  );
}

/** Growth and next steps: the pre-session brief. */
export function Sprout({ className }: { className?: string }) {
  return (
    <svg {...art} className={className} viewBox="0 0 200 200">
      <circle cx="100" cy="100" r="100" fill={PAPER} />
      <path d="M10 143c40-14 120-6 182-16a100 100 0 0 1-182 16z" fill={HILL} />
      <circle cx="138" cy="58" r="20" fill={PEACH} />
      <Sprig x={99} y={150} size={0.58} />
    </svg>
  );
}

/** Empty and quiet states: nothing waiting. */
export function Rest({ className }: { className?: string }) {
  return (
    <svg {...art} className={className} viewBox="0 0 260 130">
      <circle cx="162" cy="62" r="38" fill={PEACH} />
      <Bird x={130} y={16} size={0.8} />
      <path d="M5 68c50-18 110-8 170-14s60-6 80-8v46c0 18-14 30-32 30H37c-18 0-32-14-32-32z" fill={HILL} />
      <path d="M5 90c60-12 140 8 250-4v6c0 18-14 30-32 30H37c-18 0-32-14-32-32z" fill={TIDE} />
      <Sprig x={62} y={90} size={0.38} />
    </svg>
  );
}

/** Reflection: summaries. */
export function StillWater({ className }: { className?: string }) {
  return (
    <svg {...art} className={className} viewBox="0 0 340 210" preserveAspectRatio="xMidYMid slice">
      <rect width="340" height="210" fill={PEACH_TINT} />
      <circle cx="212" cy="122" r="42" fill={PEACH} />
      <Bird x={166} y={52} />
      <Bird x={188} y={40} size={0.8} />
      <path d="M0 108c60-12 120 4 190-4s110 0 150-6v22H0z" fill={HILL} />
      <rect y="118" width="340" height="92" fill={MIST} />
      <path d="M188 133h48M182 150h62M196 167h36M205 182h18" stroke={PEACH} strokeWidth="4" strokeLinecap="round" />
      <path d="M30 144h42M262 154h46M66 180h32" stroke={PAPER} strokeWidth="3.5" strokeLinecap="round" />
      <Sprig x={42} y={118} size={0.42} />
    </svg>
  );
}

/** The round mark next to the product name. */
export function Logo({ size = 40 }: { size?: number }) {
  return (
    <svg {...art} width={size} height={size} viewBox="0 0 48 48" style={{ flex: "none" }}>
      <circle cx="24" cy="24" r="24" fill={TIDE} />
      <circle cx="30" cy="17" r="8" fill={PEACH} />
      <path d="M15 35c5-6 9-11 14-17" fill="none" stroke={PAPER} strokeWidth="2.5" strokeLinecap="round" />
      <path d="M20 29c-6 0-8-3-8-7 5 0 8 2 8 7z" fill={SAGE} />
      <path d="M22 26c4-1 8 1 8 5-4 1-8-1-8-5z" fill={PAPER} />
    </svg>
  );
}
