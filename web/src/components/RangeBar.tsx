/**
 * RangeBar: a small horizontal SVG placing the central value inside its sensitivity range.
 * Positions are geometry only; the labels are the server's slot displays.
 */
import type { Slot } from '../api';

/** Low–central–high bar for a study sensitivity range (not a confidence interval). */
export function RangeBar({ low, central, high }: { low: Slot; central: Slot; high: Slot }) {
  const lo = Number(low.value);
  const hi = Number(high.value);
  const mid = Number(central.value);
  const span = hi - lo || 1;
  const pos = 20 + ((mid - lo) / span) * 260;
  return (
    <figure className="range">
      <svg
        viewBox="0 0 300 44"
        width="100%"
        role="img"
        aria-label={`Central ${central.display} ${central.unit}, range ${low.display} to ${high.display}`}
      >
        <rect x="20" y="16" width="260" height="10" rx="5" fill="var(--surface-2)" stroke="var(--line-strong)" />
        <circle cx={pos} cy="21" r="8" fill="var(--primary)" stroke="var(--surface)" strokeWidth="2" />
        <text x="20" y="42" fontSize="11" fill="var(--ink-2)">
          {low.display}
        </text>
        <text x="280" y="42" fontSize="11" textAnchor="end" fill="var(--ink-2)">
          {high.display}
        </text>
      </svg>
      <figcaption className="meta">study sensitivity range, not a confidence interval</figcaption>
    </figure>
  );
}
