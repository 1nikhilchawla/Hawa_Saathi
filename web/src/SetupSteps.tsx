/**
 * The four Household setup steps (Where → Safety → Your day → Events) and the step buttons.
 * They only render answers and report changes: Setup in Profile.tsx owns every answer, the
 * safety gate and the confirmation asked before an answer moves away from a hazard.
 */
import { Check, CircleHelp, CookingPot, Flame, Fuel, Heater, Lock, Pin, Sparkles, type LucideIcon } from 'lucide-react';
import { useRef } from 'react';
import type { AIResult, Profile as ProfileData, SafetyFlagsBody } from './api';
import { exitQuestion, LeaveSafety } from './components/LeaveSafety';
import { Banner, Button, ChoiceTile, StateChip } from './components/ui';
import { limit, t } from './copy';
import { EN, prepareLanguage, useT } from './i18n';
import { localityOptions } from './localities';
import type { SafetyResult } from './safety';
import type { Answered, DayDraft, ScreenProps } from './state';
import type { TimeSuggestion } from './timeparse';

/** Indoor burning answers, with the icon and hint each tile shows. */
export const BURNING: { value: SafetyFlagsBody['burning_now']; label: string; hint: string; icon: LucideIcon }[] = [
  { value: 'none', label: 'Nothing is burning indoors', hint: 'No fire, stove or heater on inside', icon: Check },
  { value: 'charcoal', label: 'Angithi / charcoal', hint: 'Coal or charcoal burning in a room', icon: Flame },
  { value: 'biomass', label: 'Chulha / wood or dung', hint: 'Cooking fire inside the home', icon: CookingPot },
  { value: 'gas_heater', label: 'Gas heater', hint: 'A heater burning gas', icon: Heater },
  { value: 'kerosene', label: 'Kerosene heater or stove', hint: 'Mitti ka tel heater or stove', icon: Fuel },
  { value: 'unknown', label: 'Not sure', hint: 'We will ask one more question', icon: CircleHelp },
];
/** Cooking fuel answers. */
export const FUEL: { value: ProfileData['current_fuel']; label: string }[] = [
  { value: 'unknown', label: 'Not sure' },
  { value: 'lpg', label: 'LPG' },
  { value: 'solid', label: 'Traditional solid fuel' },
  { value: 'mixed', label: 'Both LPG and solid fuel' },
  { value: 'electric', label: 'Electric' },
];
/** Room answers. */
export const ROOMS: { value: ProfileData['room']; label: string }[] = [
  { value: 'unknown', label: 'Not sure' },
  { value: 'single', label: 'One room' },
  { value: 'multiple', label: 'More than one room' },
];
/** Budget answers. */
export const BUDGET: { value: ProfileData['budget']; label: string }[] = [
  { value: 'unknown', label: 'Not sure' },
  { value: 'zero', label: 'Nothing to spend' },
  { value: 'flexible', label: 'Some flexibility' },
];
const EXAMPLE = 'School ki chhutti fixed hai, samaan baad mein';
const VENTILATION: { value: ProfileData['ventilation']; label: string }[] = [
  { value: 'open', label: 'Air can move (door or window open)' },
  { value: 'closed', label: 'Closed' },
  { value: 'unknown', label: 'Not sure' },
];
const TRAVEL: { value: DayDraft['errand']['mode']; label: string }[] = [
  { value: 'walk', label: 'Walk' },
  { value: 'cycle', label: 'Cycle' },
  { value: 'auto', label: 'Auto-rickshaw' },
  { value: 'bus', label: 'Bus' },
  { value: 'car', label: 'Car' },
  { value: 'shared', label: 'Shared ride' },
  { value: 'unknown', label: 'Not sure' },
];
type BooleanSafetyKey = {
  [K in keyof SafetyFlagsBody]-?: SafetyFlagsBody[K] extends boolean | undefined ? K : never;
}[keyof SafetyFlagsBody];
const SYMPTOMS: [BooleanSafetyKey, string][] = [
  ['suspected_co', 'Fumes or suspected carbon monoxide'],
  ['blue_lips', 'Blue or grey lips'],
  ['severe_breathlessness', 'Severe or worsening trouble breathing'],
  ['child_distress', 'A child struggling to breathe or with chest indrawing'],
  ['child_fast_at_rest', 'A child breathing fast at rest'],
  ['new_breathlessness', 'New breathlessness'],
];

/** A change that moves an answer away from a hazard, held until the adult confirms. */
export type Pending = { changes: Partial<ProfileData>; keys: (keyof Answered)[]; from: SafetyResult };
/** Apply household answers through Setup's safety gate. */
export type Update = (changes: Partial<ProfileData>, keys?: (keyof Answered)[]) => void;
type Flag = <K extends keyof SafetyFlagsBody>(key: K, value: SafetyFlagsBody[K], keys?: (keyof Answered)[]) => void;
type Dispatch = ScreenProps['dispatch'];

/** Step 1: the locality, the language and the way to the example household. */
export function WhereStep({
  profile,
  answered,
  update,
  dispatch,
}: {
  profile: ProfileData;
  answered: Answered;
  update: Update;
  dispatch: Dispatch;
}) {
  const tr = useT();
  const lang = profile.language;
  return (
    <>
      <label className="field">
        <span>{tr('Locality')}</span>
        <select value={answered.locality ? profile.locality : ''} onChange={(e) => update({ locality: e.target.value }, ['locality'])}>
          <option value="" disabled>
            {tr('Choose a locality')}
          </option>
          {localityOptions(lang).map((loc) => (
            <option key={loc.id} value={loc.id}>
              {loc.label}
            </option>
          ))}
        </select>
      </label>
      <label className="field">
        <span>{tr('Language')}</span>
        <select
          value={lang}
          onChange={(e) => {
            const language = e.target.value as ProfileData['language'];
            void prepareLanguage(language).then(() => dispatch({ type: 'profile', changes: { language } }));
          }}
        >
          <option value="en" lang="en">
            English
          </option>
          <option value="hi" lang="hi">
            हिंदी
          </option>
          <option value="pa" lang="pa">
            ਪੰਜਾਬੀ
          </option>
        </select>
      </label>
      {lang === 'pa' ? <p className="meta">{tr('Punjabi screens show English text for now.')}</p> : null}
      <div className="onboard-alt section">
        <Button variant="tertiary" onClick={() => dispatch({ type: 'example' })}>
          {t('tryExample', lang)}
        </Button>
        <p className="meta">{tr('Your details stay in this tab.')}</p>
      </div>
    </>
  );
}

/** Step 2: indoor burning, the room's ventilation and red-flag symptoms, with the exit question. */
export function SafetyStep({
  profile,
  answered,
  pending,
  onLeave,
  onNotSure,
  flag,
  update,
  nothingBurning,
  safetyAnswered,
  safetyOk,
}: {
  profile: ProfileData;
  answered: Answered;
  pending: Pending | null;
  onLeave: (pending: Pending) => void;
  onNotSure: () => void;
  flag: Flag;
  update: Update;
  nothingBurning: boolean;
  safetyAnswered: boolean;
  safetyOk: boolean;
}) {
  const tr = useT();
  return (
    <>
      {pending ? (
        <LeaveSafety question={exitQuestion(pending.from.templateIds)} onYes={() => onLeave(pending)} onNotSure={onNotSure} />
      ) : null}
      <fieldset>
        <legend>{tr('Is any fuel burning indoors right now?')}</legend>
        <div className="choices">
          {BURNING.map((option) => (
            <ChoiceTile
              key={option.value}
              name="burning"
              value={option.value}
              checked={answered.burning && profile.safety.burning_now === option.value}
              onChange={() => flag('burning_now', option.value, ['burning'])}
              icon={option.icon}
              label={tr(option.label)}
              hint={tr(option.hint)}
            />
          ))}
        </div>
      </fieldset>
      {nothingBurning ? null : (
        <fieldset>
          <legend>{tr('Is that room closed right now?')}</legend>
          {VENTILATION.map((option) => (
            <label key={option.value} className="check">
              <input
                type="radio"
                name="ventilation"
                value={option.value}
                checked={answered.ventilation && profile.ventilation === option.value}
                onChange={() => update({ ventilation: option.value }, ['ventilation'])}
              />
              {tr(option.label)}
            </label>
          ))}
        </fieldset>
      )}
      <fieldset>
        <legend>{tr('Is any of this happening now?')}</legend>
        {SYMPTOMS.map(([key, label]) => (
          <label key={key} className="check">
            <input type="checkbox" checked={profile.safety[key] === true} onChange={(e) => flag(key, e.target.checked)} />
            {tr(label)}
          </label>
        ))}
        <label className="check">
          <input
            type="checkbox"
            checked={profile.safety.chest_pain === 'new_or_concerning'}
            onChange={(e) => flag('chest_pain', e.target.checked ? 'new_or_concerning' : 'none')}
          />
          {tr('New or worrying chest pain')}
        </label>
      </fieldset>
      {!safetyAnswered ? (
        <Banner tone="info">{tr('Answer the safety questions to continue. Get help stays one tap away.')}</Banner>
      ) : !safetyOk ? (
        <Banner tone="warn">{tr('Please answer the safety question clearly before planning. Get help stays one tap away.')}</Banner>
      ) : null}
    </>
  );
}

/** What Setup's "Describe your day" hook holds: the text, the AI reading and the times found. */
export type Describe = {
  text: string;
  setText: (text: string) => void;
  result: AIResult | null;
  dismiss: () => void;
  busy: boolean;
  error: string | null;
  suggestions: TimeSuggestion[];
  interpret: () => void;
  confirmProposal: () => void;
};

/** Step 3, first card: "Describe your day", consent, Interpret and what came back. */
export function DescribeCard({
  lang,
  consent,
  dispatch,
  describe,
}: {
  lang: ProfileData['language'];
  consent: ScreenProps['state']['consent'];
  dispatch: Dispatch;
  describe: Describe;
}) {
  const tr = useT();
  const textArea = useRef<HTMLTextAreaElement>(null);
  const { text, setText, result, dismiss, busy, error, suggestions, interpret, confirmProposal } = describe;
  return (
    <section className="card card--flat" aria-labelledby="describe-h">
      <h3 id="describe-h">{tr('Tell us about your day (Hindi, Hinglish or English)')}</h3>
      <label className="field section">
        <span>{tr('What is fixed and what can move?')}</span>
        <textarea ref={textArea} maxLength={limit('text_cap')} value={text} onChange={(e) => setText(e.target.value)} rows={3} />
      </label>
      <div className="pills">
        <button type="button" className="pill" onClick={() => setText(EXAMPLE)}>
          <Sparkles size={14} aria-hidden="true" />
          {tr('Example:')} <span lang="hi-Latn">{EXAMPLE}</span>
        </button>
      </div>
      <label className="check section">
        <input
          type="checkbox"
          checked={consent.adult_managed}
          onChange={(e) => dispatch({ type: 'consent', consent: { ...consent, adult_managed: e.target.checked } })}
        />
        {tr('An adult manages this household profile')}
      </label>
      <label className="check">
        <input
          type="checkbox"
          checked={consent.allow_remote}
          onChange={(e) => dispatch({ type: 'consent', consent: { ...consent, allow_remote: e.target.checked } })}
        />
        {tr('Send a redacted version to the AI provider (names, numbers and health words are removed first)')}
      </label>
      <div className="actions">
        <Button variant="primary" onClick={interpret} loading={busy} disabled={text.trim() === ''}>
          {busy ? t('loading', lang) : tr('Interpret')}
        </Button>
      </div>
      {error ? <Banner tone="error">{tr('Could not interpret ({error}). Add the times on the next step.', { error })}</Banner> : null}
      {result && result.mode === 'model' && result.proposal ? (
        <ProposalCard
          proposal={result.proposal}
          onConfirm={confirmProposal}
          onEdit={() => {
            dismiss();
            textArea.current?.focus();
          }}
        />
      ) : null}
      {result && result.mode !== 'model' ? <Banner tone="info">{tr('Add the times on the next step.')}</Banner> : null}
      {suggestions.length > 0 ? (
        <p className="meta section" role="status">
          {tr('Times found: {times}. Confirm them on the next step.', { times: suggestions.map((s) => s.time).join(', ') })}
        </p>
      ) : null}
    </section>
  );
}

/** Step 3, second card: cooking fuel, rooms, budget and whether anyone is more sensitive. */
export function HomeCard({ profile, update }: { profile: ProfileData; update: Update }) {
  const tr = useT();
  return (
    <section className="card card--flat" aria-labelledby="home-h">
      <h3 id="home-h">{tr('Your home')}</h3>
      <div className="section">
        <label className="field">
          <span>{tr('Cooking fuel in use')}</span>
          <select value={profile.current_fuel} onChange={(e) => update({ current_fuel: e.target.value as ProfileData['current_fuel'] })}>
            {FUEL.map((o) => (
              <option key={o.value} value={o.value}>
                {tr(o.label)}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>{tr('Rooms')}</span>
          <select value={profile.room} onChange={(e) => update({ room: e.target.value as ProfileData['room'] })}>
            {ROOMS.map((o) => (
              <option key={o.value} value={o.value}>
                {tr(o.label)}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>{tr('Budget for changes')}</span>
          <select value={profile.budget} onChange={(e) => update({ budget: e.target.value as ProfileData['budget'] })}>
            {BUDGET.map((o) => (
              <option key={o.value} value={o.value}>
                {tr(o.label)}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>
            {tr('Is anyone here more sensitive to smoke (a young child, an older adult, asthma, heart or lung illness, pregnancy)?')}
          </span>
          <select value={profile.risk_group} onChange={(e) => update({ risk_group: e.target.value as ProfileData['risk_group'] })}>
            <option value="unknown">{tr('Not sure')}</option>
            <option value="vulnerable">{tr('Yes')}</option>
            <option value="general">{tr('No')}</option>
          </select>
        </label>
      </div>
    </section>
  );
}

function TimeField({ label, value, onChange }: { label: string; value: string; onChange: (value: string) => void }) {
  const tr = useT();
  return (
    <label className="field">
      <span>{tr(label)}</span>
      <input type="time" step={900} value={value} onChange={(e) => onChange(e.target.value)} />
    </label>
  );
}

function MinutesField({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  const tr = useT();
  return (
    <label className="field">
      <span>{tr('How long (minutes)')}</span>
      <input type="number" inputMode="numeric" value={value} onChange={(e) => onChange(e.target.value)} />
    </label>
  );
}

/** Step 4: the errand that can move and the fixed pickup, with any times found in the description. */
export function EventsStep({
  day,
  editDay,
  suggestions,
  result,
  onConfirm,
  onBack,
}: {
  day: DayDraft;
  editDay: (day: DayDraft) => void;
  suggestions: TimeSuggestion[];
  result: AIResult | null;
  onConfirm: () => void;
  onBack: () => void;
}) {
  const tr = useT();
  const errand = (changes: Partial<DayDraft['errand']>) => editDay({ ...day, errand: { ...day.errand, ...changes } });
  const pickup = (changes: Partial<DayDraft['pickup']>) => editDay({ ...day, pickup: { ...day.pickup, ...changes } });
  return (
    <div className="stack">
      {result && result.mode === 'model' && result.proposal ? (
        <ProposalCard proposal={result.proposal} onConfirm={onConfirm} onEdit={onBack} />
      ) : null}
      {suggestions.length > 0 ? (
        <section className="card card--flat" aria-labelledby="found-h">
          <h3 id="found-h">{tr('Times from your description')}</h3>
          <p className="meta">{tr('Nothing is filled in until you choose.')}</p>
          <ul className="stack-sm section">
            {suggestions.map((s) => (
              <li key={s.time} className="actions">
                <span>
                  {s.time}{' '}
                  <span className="meta" lang="">
                    (“{s.from}”)
                  </span>
                </span>
                <Button small variant="secondary" onClick={() => errand({ start: s.time })}>
                  {tr('Use {time} as the errand start', { time: s.time })}
                </Button>
                <Button small variant="secondary" onClick={() => pickup({ start: s.time })}>
                  {tr('Use {time} for the pickup', { time: s.time })}
                </Button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      <fieldset className="card card--flat">
        <legend>
          {tr('An errand that can move')} <StateChip state="estimated" label="Can move" />
        </legend>
        <div className="inline-fields">
          <TimeField label="Usual start" value={day.errand.start} onChange={(v) => errand({ start: v })} />
          <MinutesField value={day.errand.duration} onChange={(v) => errand({ duration: v })} />
          <TimeField label="It can move between" value={day.errand.from} onChange={(v) => errand({ from: v })} />
          <TimeField label="and" value={day.errand.to} onChange={(v) => errand({ to: v })} />
        </div>
        <label className="check">
          <input type="checkbox" checked={day.errand.strenuous} onChange={(e) => errand({ strenuous: e.target.checked })} />
          {tr('It is strenuous exercise (running, sport)')}
        </label>
        <label className="field">
          <span>{tr('How do you go?')}</span>
          <select value={day.errand.mode} onChange={(e) => errand({ mode: e.target.value as DayDraft['errand']['mode'] })}>
            <option value="">{tr('Choose')}</option>
            {TRAVEL.map((option) => (
              <option key={option.value} value={option.value}>
                {tr(option.label)}
              </option>
            ))}
          </select>
        </label>
      </fieldset>
      <fieldset className="card card--flat">
        <legend>
          <Pin size={16} aria-hidden="true" /> {tr('A fixed school pickup (optional)')} <StateChip state="fixed" />
        </legend>
        <div className="inline-fields">
          <TimeField label="Starts at" value={day.pickup.start} onChange={(v) => pickup({ start: v })} />
          <MinutesField value={day.pickup.duration} onChange={(v) => pickup({ duration: v })} />
        </div>
      </fieldset>
      <p className="meta">{tr('Leave anything blank that does not apply: the plan says what it cannot compare instead of guessing.')}</p>
    </div>
  );
}

/** Back, Continue (locked until the step is answered) and, on the last step, Build my plan. */
export function StepActions({
  first,
  last,
  canContinue,
  canBuild,
  onBack,
  onNext,
  onBuild,
}: {
  first: boolean;
  last: boolean;
  canContinue: boolean;
  canBuild: boolean;
  onBack: () => void;
  onNext: () => void;
  onBuild: () => void;
}) {
  const tr = useT();
  return (
    <div className="step-actions">
      {first ? (
        <span />
      ) : (
        <Button variant="secondary" onClick={onBack}>
          {tr('Back')}
        </Button>
      )}
      {last ? (
        <Button variant="primary" disabled={!canBuild} onClick={onBuild}>
          {tr('Build my plan')}
        </Button>
      ) : (
        <Button variant="primary" icon={canContinue ? undefined : Lock} disabled={!canContinue} onClick={onNext}>
          {tr('Continue')}
        </Button>
      )}
    </div>
  );
}

/** The AI's reading of "Describe your day": suggestions only, applied when the adult confirms. */
function ProposalCard({
  proposal,
  onConfirm,
  onEdit,
}: {
  proposal: Record<string, string | string[]>;
  onConfirm: () => void;
  onEdit: () => void;
}) {
  const tr = useT();
  const list = (key: string) => (proposal[key] as string[] | undefined)?.join(', ') || 'none';
  return (
    <div className="card card--flat section" role="status" aria-label={tr('AI suggestion — confirm')}>
      <StateChip state="simulated" label="AI suggestion — confirm" />
      <ul className="section stack-sm">
        <li>
          {tr('Fixed:')} <EN>{list('fixed')}</EN>
        </li>
        <li>
          {tr('Can move:')} <EN>{list('flexible')}</EN>
        </li>
        <li>
          {tr('Fuel:')} <EN>{String(proposal.fuel)}</EN>
        </li>
        <li>
          {tr('Room:')} <EN>{String(proposal.room)}</EN>
        </li>
        <li>
          {tr('Budget:')} <EN>{String(proposal.budget)}</EN>
        </li>
      </ul>
      <div className="actions">
        <Button variant="primary" onClick={onConfirm}>
          {tr('Confirm these answers')}
        </Button>
        <Button variant="tertiary" onClick={onEdit}>
          {tr('Edit')}
        </Button>
      </div>
    </div>
  );
}
