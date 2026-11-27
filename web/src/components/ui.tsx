/**
 * Shared UI primitives: Button, Card, StateChip, Banner, Skeleton, Toast, Toggle, ChoiceTile,
 * SlotValue and ReceiptTile. Every number shown comes from a server slot.
 */
import { useId, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { CircleAlert, Info, TriangleAlert, WifiOff, type LucideIcon } from 'lucide-react';
import type { Receipt, Slot, Source } from '../api';
import { reasonText } from '../copy';
import { EN, Tx, hasTranslation, useT } from '../i18n';
import { STATE_META, type ChipState } from './icons';
import { SourcePill } from './SourcePill';

/** Button variants. */
export type ButtonVariant = 'primary' | 'secondary' | 'tertiary' | 'danger';

/** One button component: ≥ 44 px tall, consistent disabled and loading states. */
export function Button({
  variant = 'secondary',
  small = false,
  loading = false,
  icon: Icon,
  children,
  className,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: ButtonVariant; small?: boolean; loading?: boolean; icon?: LucideIcon }) {
  const classes = ['btn', `btn--${variant}`, small ? 'btn--sm' : '', className ?? ''].filter(Boolean).join(' ');
  return (
    <button type="button" className={classes} aria-busy={loading || undefined} disabled={rest.disabled || loading} {...rest}>
      {Icon ? <Icon size={18} aria-hidden="true" /> : null}
      {children}
    </button>
  );
}

/** A titled surface section with an optional decorative icon. */
export function Card({
  id,
  title,
  icon: Icon,
  children,
  className,
  level = 2,
}: {
  id: string;
  title: ReactNode;
  icon?: LucideIcon;
  children: ReactNode;
  className?: string;
  level?: 2 | 3;
}) {
  const Heading = level === 2 ? 'h2' : 'h3';
  return (
    <section className={`card ${className ?? ''}`} aria-labelledby={id}>
      <div className="card__head">
        {Icon ? <Icon size={22} aria-hidden="true" /> : null}
        <Heading id={id}>{title}</Heading>
      </div>
      {children}
    </section>
  );
}

/** A state chip: colour, icon and word together. */
export function StateChip({ state, label }: { state: ChipState; label?: string | undefined }) {
  const tr = useT();
  const meta = STATE_META[state];
  const Icon = meta.icon;
  return (
    <span className={`chip chip--${state}`}>
      <Icon size={14} aria-hidden="true" />
      {tr(label ?? meta.word)}
    </span>
  );
}

const BANNER_ICON: Record<'info' | 'warn' | 'error' | 'offline', LucideIcon> = {
  info: Info,
  warn: TriangleAlert,
  error: CircleAlert,
  offline: WifiOff,
};

/** An inline status banner with an icon, plain text and an optional action. */
export function Banner({
  tone,
  children,
  action,
}: {
  tone: 'info' | 'warn' | 'error' | 'offline';
  children: ReactNode;
  action?: ReactNode;
}) {
  const Icon = BANNER_ICON[tone];
  return (
    <div className={`banner banner--${tone === 'offline' ? 'info' : tone}`} role="status">
      <Icon size={20} aria-hidden="true" />
      <div className="banner__body">{children}</div>
      {action}
    </div>
  );
}

/** A placeholder block with the same shape as the content it stands in for. */
export function Skeleton({ kind }: { kind: 'hero' | 'chart' }) {
  return <div className={`skeleton skeleton--${kind}`} aria-hidden="true" />;
}

/** A short confirmation announced politely. */
export function Toast({ message }: { message: string | null }) {
  return (
    <div aria-live="polite" className="toast-region">
      {message ? <span className="toast">{message}</span> : null}
    </div>
  );
}

/** A switch built on a native checkbox. */
export function Toggle({ label, checked, onChange }: { label: string; checked: boolean; onChange: (next: boolean) => void }) {
  return (
    <label className="toggle">
      <input type="checkbox" role="switch" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      {label}
    </label>
  );
}

/** A large selectable tile around a native radio input (name = label; hint via aria-describedby). */
export function ChoiceTile({
  name,
  value,
  checked,
  onChange,
  icon: Icon,
  label,
  hint,
}: {
  name: string;
  value: string;
  checked: boolean;
  onChange: () => void;
  icon: LucideIcon;
  label: string;
  hint: string;
}) {
  const id = useId();
  return (
    <div className="choice">
      <input id={`${id}-in`} type="radio" name={name} value={value} checked={checked} onChange={onChange} aria-describedby={`${id}-hint`} />
      <Icon size={26} aria-hidden="true" />
      <label htmlFor={`${id}-in`} className="choice__label">
        {label}
      </label>
      <span id={`${id}-hint`} className="choice__hint">
        {hint}
      </span>
    </div>
  );
}

/** Server text with English words (a date like "12 Nov 2026", an order's own wording). */
const LATIN_WORD = /[A-Za-z]{2,}/;

/**
 * Render a slot value with its unit (time, date and dial strings carry no unit suffix). Values
 * written by the server in English keep lang="en" inside a Hindi page.
 */
export function SlotValue({ slot }: { slot: Slot }) {
  const tr = useT();
  const unit = slot.format === 'time' || slot.format === 'date' || slot.format === 'dial' ? '' : slot.unit;
  // A label quoted in brackets ("Very Poor" from an order) stays exactly as stated, marked English.
  const quoted = /^(.*) \((.+)\)$/.exec(unit);
  const pattern = quoted ? `${quoted[1]} ({label})` : '';
  if (quoted && hasTranslation(pattern))
    return (
      <span className="slot" data-slot={slot.id}>
        <span lang={LATIN_WORD.test(slot.display) ? 'en' : undefined}>{slot.display}</span>{' '}
        <Tx text={pattern} parts={{ label: <EN>{quoted[2]}</EN> }} />
      </span>
    );
  // Otherwise the unit is translated when the dictionary has it; an untranslated unit ("km") is English.
  const translated = hasTranslation(unit);
  const english = LATIN_WORD.test(slot.display) || (!translated && LATIN_WORD.test(unit));
  return (
    <span className="slot" data-slot={slot.id} lang={english ? 'en' : undefined}>
      {slot.display}
      {unit === '' ? '' : ` ${translated ? tr(unit) : unit}`}
    </span>
  );
}

const DIRECTION_WORD: Record<Slot['direction'], string> = {
  less: 'less',
  more: 'more',
  same: 'no change',
  none: 'no clear direction',
};

/** Opens the source drawer for a source, returning focus to the opener; `evidence` is the exact label. */
export type SourceOpener = (source: Source, opener: HTMLButtonElement, evidence?: string) => void;

/**
 * A receipt tile: hero number, sub-line, one state chip and one source pill. The pill uses a plain
 * label ("CPCB/DPCC station · date", "Example", "Your entry"); the exact evidence label, source
 * ID and hash are in the drawer it opens.
 */
export function ReceiptTile({
  title,
  receipt,
  sub,
  children,
  onOpen,
  recordedOn,
}: {
  title: string;
  receipt: Receipt;
  sub?: ReactNode;
  children?: ReactNode;
  onOpen: SourceOpener;
  recordedOn?: string | undefined;
}) {
  const tr = useT();
  const delta = receipt.delta_slot;
  const state: ChipState = receipt.state === 'unknown' ? 'unknown' : receipt.state;
  const primary = receipt.source_ids[0];
  return (
    <article className="tile" aria-label={title}>
      <p className="tile__title">{title}</p>
      {delta ? (
        <p className="tile__hero">
          <SlotValue slot={delta} />
          {delta.direction !== 'none' || delta.format === 'range' ? <small> {tr(DIRECTION_WORD[delta.direction])}</small> : null}
        </p>
      ) : (
        <p className="tile__hero">
          <small>{tr(reasonText(receipt.reason_id))}</small>
        </p>
      )}
      {sub ? <p className="tile__sub">{sub}</p> : null}
      {delta ? <p className="tile__sub">{tr(reasonText(receipt.reason_id))}</p> : null}
      <div className="tile__foot">
        <StateChip state={state} label={receipt.reason_id === 'mode_not_entered' ? 'Not entered' : undefined} />
        {primary ? <SourcePill id={primary} evidence={receipt.evidence_kind} recordedOn={recordedOn} onOpen={onOpen} /> : null}
      </div>
      {children}
    </article>
  );
}
