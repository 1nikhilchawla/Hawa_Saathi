/**
 * The original Hawa Saathi brand mark (wind lines and a leaf) and the state-icon mapping.
 * Every icon here is decorative: it is hidden from assistive technology and always sits next
 * to a text label.
 */
import { Archive, Calculator, CircleCheck, CircleHelp, FlaskConical, Pin, Shield, type LucideIcon } from 'lucide-react';

/** Brand mark: three wind strokes and a leaf, drawn in currentColor. */
export function BrandMark({ size = 28 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true" focusable="false">
      <path d="M3 11h14a4 4 0 1 0-4-4" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" />
      <path d="M3 17h19a4 4 0 1 1-4 4" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" />
      <path d="M3 23h8" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" />
      <path d="M21 13c1-6 6-8 9-8-0.5 5-3 9-9 8z" fill="currentColor" opacity="0.85" />
    </svg>
  );
}

/** Receipt and evidence states shown as chips. */
export type ChipState = 'estimated' | 'known_zero' | 'unknown' | 'blocked' | 'simulated' | 'archived' | 'fixed';

/** Icon and word for each chip state: colour is never the only signal. */
export const STATE_META: Record<ChipState, { icon: LucideIcon; word: string }> = {
  estimated: { icon: Calculator, word: 'Estimate' },
  known_zero: { icon: CircleCheck, word: 'Known zero' },
  unknown: { icon: CircleHelp, word: 'Unknown' },
  blocked: { icon: Shield, word: 'No change claimed' },
  simulated: { icon: FlaskConical, word: 'Simulated' },
  archived: { icon: Archive, word: 'Archived observation' },
  fixed: { icon: Pin, word: 'Fixed' },
};

/** Map an evidence label to its chip state. */
export function evidenceState(kind: string): ChipState {
  if (kind === 'archived observation') return 'archived';
  if (kind === 'simulated') return 'simulated';
  if (kind === 'user-reported') return 'fixed';
  if (kind === 'forecast') return 'unknown';
  return 'estimated';
}
