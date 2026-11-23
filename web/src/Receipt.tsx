/**
 * One receipt card. Every number is a server slot rendered as `display unit`, always with its
 * period, source and evidence label. State colour is always paired with a word and an icon.
 */
import type { Receipt as ReceiptData, Slot } from './api';
import { boundaryText, reasonText } from './copy';

const STATE_WORD: Record<ReceiptData['state'], { word: string; icon: string }> = {
  estimated: { word: 'Estimate', icon: '◆' },
  known_zero: { word: 'Known zero', icon: '○' },
  unknown: { word: 'Unknown', icon: '?' },
  blocked: { word: 'No change claimed', icon: '■' },
};

const DIRECTION_WORD: Record<Slot['direction'], string> = {
  less: 'less',
  more: 'more',
  same: 'no change',
  none: 'no clear direction',
};

/** Render a slot value with its unit (a dial string or time has no unit suffix). */
export function SlotValue({ slot }: { slot: Slot }) {
  const unit = slot.format === 'time' || slot.format === 'date' || slot.format === 'dial' ? '' : ` ${slot.unit}`;
  return (
    <span className="slot" data-slot={slot.id}>
      {slot.display}
      {unit}
    </span>
  );
}

/** Small provenance line: period, source and the single evidence label. */
export function Provenance({ slot }: { slot: Slot }) {
  return (
    <span className="provenance">
      {slot.period ? `${slot.period} · ` : ''}
      source {slot.source_id} · {slot.evidence_kind}
    </span>
  );
}

/** A receipt card with heading `title`. */
export function ReceiptCard({ title, receipt, extra }: { title: string; receipt: ReceiptData; extra?: React.ReactNode }) {
  const state = STATE_WORD[receipt.state];
  const delta = receipt.delta_slot;
  const range = receipt.low_slot && receipt.high_slot && receipt.low_slot.display !== receipt.high_slot.display;
  return (
    <article className={`card receipt state-${receipt.state}`} aria-label={title}>
      <h3>{title}</h3>
      <p className="state-tag">
        <span aria-hidden="true">{state.icon}</span> {state.word}
      </p>
      {delta ? (
        <p className="headline">
          <SlotValue slot={delta} /> {DIRECTION_WORD[delta.direction]}
        </p>
      ) : null}
      {receipt.baseline_slot && receipt.alternative_slot ? (
        <p>
          <SlotValue slot={receipt.baseline_slot} /> → <SlotValue slot={receipt.alternative_slot} />
        </p>
      ) : receipt.baseline_slot ? (
        <p>
          Baseline: <SlotValue slot={receipt.baseline_slot} />
        </p>
      ) : null}
      {range && receipt.low_slot && receipt.high_slot ? (
        <p>
          Sensitivity: <SlotValue slot={receipt.low_slot} /> to <SlotValue slot={receipt.high_slot} /> (study sensitivity range, not a
          confidence interval)
        </p>
      ) : null}
      <p className="reason">{reasonText(receipt.reason_id)}</p>
      {delta ? (
        <p>
          <Provenance slot={delta} />
        </p>
      ) : (
        <p className="provenance">
          sources {receipt.source_ids.join(', ')} · {receipt.evidence_kind}
        </p>
      )}
      <p className="boundary">{boundaryText(receipt.boundary)}</p>
      {extra}
    </article>
  );
}
