import { encode } from "uqr";

/** A QR code drawn on this server as one SVG path: its content is sent to no other service. */
export function QrCode({ value, label, className }: { value: string; label: string; className?: string }) {
  // The white border of 4 modules is part of the QR standard: without it some cameras do not read the code.
  const { size, data } = encode(value, { border: 4 });
  const dark = data.flatMap((row, y) => row.flatMap((on, x) => (on ? `M${x} ${y}h1v1h-1z` : []))).join("");
  return (
    <svg role="img" aria-label={label} viewBox={`0 0 ${size} ${size}`} shapeRendering="crispEdges" className={className}>
      <rect width={size} height={size} fill="#fff" />
      <path d={dark} fill="#000" />
    </svg>
  );
}
