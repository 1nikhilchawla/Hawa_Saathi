/**
 * Household: a blank 4-step setup (Where → Safety → Your day → Events) in one route. Nothing is
 * pre-selected; planning waits for explicit answers to the place and both safety questions. A
 * combustion or red-flag answer jumps straight to Help, and moving an answer away from a hazard
 * asks for explicit confirmation first. The example household is shown read-only with
 * "Enter my details", which clears every example value.
 */
import { Check, CircleHelp, CookingPot, Flame, Fuel, Heater, Lock, Pin, Sparkles, type LucideIcon } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { ApiError, fetchAI, type AIResult, type Profile as ProfileData, type SafetyFlagsBody } from './api';
import { exitQuestion, LeaveSafety } from './components/LeaveSafety';
import { Stepper } from './components/Stepper';
import { Banner, Button, ChoiceTile, StateChip } from './components/ui';
import { limit, t } from './copy';
import { EN, prepareLanguage, useT } from './i18n';
import { localityLabel, localityOptions } from './localities';
import { assessSafety, routeFor, type SafetyResult } from './safety';
import { allAnswered, blankDay, isActive, type Answered, type DayDraft, type ScreenProps } from './state';
import { parseTimes, type TimeSuggestion } from './timeparse';

const STEPS = ['Where is your household?', 'Safety right now', 'Your day', 'Events'];
const EXAMPLE = 'School ki chhutti fixed hai, samaan baad mein';
const BURNING: { value: SafetyFlagsBody['burning_now']; label: string; hint: string; icon: LucideIcon }[] = [
  { value: 'none', label: 'Nothing is burning indoors', hint: 'No fire, stove or heater on inside', icon: Check },
  { value: 'charcoal', label: 'Angithi / charcoal', hint: 'Coal or charcoal burning in a room', icon: Flame },
  { value: 'biomass', label: 'Chulha / wood or dung', hint: 'Cooking fire inside the home', icon: CookingPot },
  { value: 'gas_heater', label: 'Gas heater', hint: 'A heater burning gas', icon: Heater },
  { value: 'kerosene', label: 'Kerosene heater or stove', hint: 'Mitti ka tel heater or stove', icon: Fuel },
  { value: 'unknown', label: 'Not sure', hint: 'We will ask one more question', icon: CircleHelp },
];
const VENTILATION: { value: ProfileData['ventilation']; label: string }[] = [
  { value: 'open', label: 'Air can move (door or window open)' },
  { value: 'closed', label: 'Closed' },
  { value: 'unknown', label: 'Not sure' },
];
const FUEL: { value: ProfileData['current_fuel']; label: string }[] = [
  { value: 'unknown', label: 'Not sure' },
  { value: 'lpg', label: 'LPG' },
  { value: 'solid', label: 'Traditional solid fuel' },
  { value: 'mixed', label: 'Both LPG and solid fuel' },
  { value: 'electric', label: 'Electric' },
];
const ROOMS: { value: ProfileData['room']; label: string }[] = [
  { value: 'unknown', label: 'Not sure' },
  { value: 'single', label: 'One room' },
  { value: 'multiple', label: 'More than one room' },
];
const BUDGET: { value: ProfileData['budget']; label: string }[] = [
  { value: 'unknown', label: 'Not sure' },
  { value: 'zero', label: 'Nothing to spend' },
  { value: 'flexible', label: 'Some flexibility' },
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
const SYMPTOMS: [keyof SafetyFlagsBody, string][] = [
  ['suspected_co', 'Fumes or suspected carbon monoxide'],
  ['blue_lips', 'Blue or grey lips'],
  ['severe_breathlessness', 'Severe or worsening trouble breathing'],
  ['child_distress', 'A child struggling to breathe or with chest indrawing'],
  ['child_fast_at_rest', 'A child breathing fast at rest'],
  ['new_breathlessness', 'New breathlessness'],
];

/** The Events step as editable text, rebuilt from the request so it survives navigation. */
function draftFrom(state: ScreenProps['state']): DayDraft {
  const { inputs, profile } = state.request;
  const window = (id: string) => inputs.event_windows.find((w) => w.event === id);
  const errand = window('errand');
  const pickup = window('pickup');
  const span = inputs.allowed_span;
  return {
    errand: {
      start: errand?.start ?? '',
      duration: errand ? String(errand.duration_min) : '',
      from: span?.start ?? '',
      to: span?.end ?? '',
      strenuous: profile.flexible.some((e) => e.id === 'errand' && e.activity === 'strenuous'),
      mode: profile.flexible.find((e) => e.id === 'errand')?.mode ?? '',
    },
    pickup: { start: pickup?.start ?? '', duration: pickup ? String(pickup.duration_min) : '' },
  };
}

const active = (result: SafetyResult) => result.state === 'emergency' || result.state === 'urgent';

/** The household screen. */
export default function Profile(props: ScreenProps) {
  return props.state.household === 'example' ? <ExampleSummary {...props} /> : <Setup {...props} />;
}

/** The calm banner shown wherever the example household is in use. */
export function ExampleBanner({ onEnter }: { onEnter: () => void }) {
  const tr = useT();
  return (
    <Banner
      tone="info"
      action={
        <Button small variant="secondary" onClick={onEnter}>
          {tr('Enter my details')}
        </Button>
      }
    >
      {tr('Example household — replace with yours. Its values are labelled “Example”.')}
    </Banner>
  );
}

/** Read-only example household with the way out to a blank setup. */
function ExampleSummary({ state, dispatch, navigate }: ScreenProps) {
  const tr = useT();
  const { profile, inputs } = state.request;
  const lang = profile.language;
  const errand = inputs.event_windows.find((w) => w.event === 'errand');
  const pickup = inputs.event_windows.find((w) => w.event === 'pickup');
  const rows: [string, string][] = [
    ['Place', localityLabel(profile.locality, lang) ?? profile.locality],
    ['Burning indoors now', BURNING.find((b) => b.value === profile.safety.burning_now)?.label ?? ''],
    ['Cooking fuel', FUEL.find((f) => f.value === profile.current_fuel)?.label ?? ''],
    ['Rooms', ROOMS.find((r) => r.value === profile.room)?.label ?? ''],
    ['Budget for changes', BUDGET.find((b) => b.value === profile.budget)?.label ?? ''],
    [
      'Errand',
      errand
        ? tr('{start}, can move {from}–{to}', {
            start: errand.start,
            from: inputs.allowed_span?.start ?? '',
            to: inputs.allowed_span?.end ?? '',
          })
        : 'none',
    ],
    ['School pickup (fixed)', pickup?.start ?? 'none'],
  ];
  return (
    <>
      <div className="page-head">
        <h1>{t('navProfile', lang)}</h1>
      </div>
      <ExampleBanner onEnter={() => dispatch({ type: 'enter_details' })} />
      <section className="card section" aria-labelledby="example-h">
        <h2 id="example-h">{t('exampleHousehold', lang)}</h2>
        <dl className="summary section">
          {rows.map(([label, value]) => (
            <div key={label}>
              <dt>{tr(label)}</dt>
              <dd>
                {tr(value)} <StateChip state="simulated" />
              </dd>
            </div>
          ))}
        </dl>
        <div className="actions">
          <Button variant="primary" onClick={() => navigate('today')}>
            {tr('See the example plan')}
          </Button>
        </div>
      </section>
    </>
  );
}

/** The blank 4-step setup for the family's own household. */
function Setup({ state, dispatch, navigate }: ScreenProps) {
  const tr = useT();
  const profile = state.request.profile;
  const lang = profile.language;
  const answered = state.answered;
  const [step, setStep] = useState(0);
  const [text, setText] = useState('');
  const [result, setResult] = useState<AIResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [suggestions, setSuggestions] = useState<TimeSuggestion[]>([]);
  const [day, setDay] = useState<DayDraft>(() => (state.household === 'none' ? blankDay() : draftFrom(state)));
  const [pending, setPending] = useState<{ changes: Partial<ProfileData>; keys: (keyof Answered)[]; from: SafetyResult } | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const textArea = useRef<HTMLTextAreaElement>(null);
  const moved = useRef(false);
  const gate = assessSafety(profile.safety, '', profile.ventilation);
  const nothingBurning = answered.burning && profile.safety.burning_now === 'none';
  const safetyAnswered = answered.burning && (nothingBurning || answered.ventilation);
  const safetyOk = safetyAnswered && gate.state === 'clear';

  useEffect(() => {
    if (moved.current) heading.current?.focus();
  }, [step]);

  function go(next: number) {
    moved.current = true;
    setStep(next);
  }

  function apply(changes: Partial<ProfileData>, keys: (keyof Answered)[]) {
    const next = { ...profile, ...changes };
    const result = assessSafety(next.safety, '', next.ventilation);
    dispatch({ type: 'profile', changes, answered: keys });
    dispatch({ type: 'safety', result });
    // Jump to Help when a change introduces a hazard; an already-active one stays visible on
    // Help and in the Get help button while the family reaches the answer to change it.
    if (active(result) && !active(gate)) navigate('help');
  }

  function update(changes: Partial<ProfileData>, keys: (keyof Answered)[] = []) {
    const next = { ...profile, ...changes };
    const result = assessSafety(next.safety, '', next.ventilation);
    // Moving away from a hazard never unlocks planning silently: ask first.
    if (answered.burning && active(gate) && !active(result)) {
      setPending({ changes, keys, from: gate });
      return;
    }
    apply(changes, keys);
  }

  function flag<K extends keyof SafetyFlagsBody>(key: K, value: SafetyFlagsBody[K], keys: (keyof Answered)[] = []) {
    update({ safety: { ...profile.safety, [key]: value } }, keys);
  }

  function editDay(next: DayDraft) {
    setDay(next);
    dispatch({ type: 'day', day: next });
  }

  async function interpret() {
    const textGate = assessSafety(profile.safety, text, profile.ventilation);
    dispatch({ type: 'safety', result: textGate });
    if (routeFor(textGate) === 'help') {
      navigate('help');
      return;
    }
    // Clock times are found here, deterministically, and only offered on the next step.
    setSuggestions(parseTimes(text));
    setBusy(true);
    setError(null);
    try {
      setResult(
        await fetchAI('profile', {
          text,
          language: lang,
          consent: state.consent,
          safety: profile.safety,
          ventilation: profile.ventilation,
          confirmed_fixed: profile.fixed.map((e) => e.kind),
          revision: profile.revision,
        }),
      );
    } catch (exc) {
      setError(exc instanceof ApiError ? exc.messageId : 'error.offline');
    } finally {
      setBusy(false);
    }
  }

  function confirmProposal() {
    const proposal = result?.proposal;
    if (!proposal) return;
    const changes: Partial<ProfileData> = {};
    if (proposal.fuel !== 'unknown') changes.current_fuel = proposal.fuel as ProfileData['current_fuel'];
    if (proposal.room !== 'unknown') changes.room = proposal.room as ProfileData['room'];
    if (proposal.budget !== 'unknown') changes.budget = proposal.budget as ProfileData['budget'];
    update(changes);
    setResult(null);
  }

  const canContinue = step === 0 ? answered.locality : step === 1 ? safetyOk : true;
  const stepTitle = tr(STEPS[step] ?? '');
  const timeField = (label: string, value: string, set: (v: string) => void) => (
    <label className="field">
      <span>{tr(label)}</span>
      <input type="time" step={900} value={value} onChange={(e) => set(e.target.value)} />
    </label>
  );
  const minutesField = (value: string, set: (v: string) => void) => (
    <label className="field">
      <span>{tr('How long (minutes)')}</span>
      <input type="number" inputMode="numeric" value={value} onChange={(e) => set(e.target.value)} />
    </label>
  );
  return (
    <>
      <div className="page-head">
        <h1>{t('navProfile', lang)}</h1>
        <p>{tr('Four short steps. Nothing is chosen for you; nothing you type is stored after you leave.')}</p>
      </div>
      <Stepper steps={STEPS} current={step} />
      {isActive(state.safety) ? (
        <Banner
          tone="warn"
          action={
            <Button small variant="danger" onClick={() => navigate('help')}>
              {t('getHelp', lang)}
            </Button>
          }
        >
          {tr('Safety help is active. Planning stays paused until you leave safety help and confirm everyone is safe.')}
        </Banner>
      ) : null}
      <section className="card" aria-labelledby="step-h">
        <h2 id="step-h" ref={heading} tabIndex={-1}>
          {stepTitle}
        </h2>
        <div className="section">
          {step === 0 ? (
            <>
              <label className="field">
                <span>{tr('Locality')}</span>
                <select
                  value={answered.locality ? profile.locality : ''}
                  onChange={(e) => update({ locality: e.target.value }, ['locality'])}
                >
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
          ) : null}

          {step === 1 ? (
            <>
              {pending ? (
                <LeaveSafety
                  question={exitQuestion(pending.from.templateIds)}
                  onYes={() => {
                    apply(pending.changes, pending.keys);
                    // The same explicit "Yes" as Leave safety help: the only way an alert ends.
                    dispatch({ type: 'leave_safety' });
                    setPending(null);
                  }}
                  onNotSure={() => {
                    setPending(null);
                    navigate('help');
                  }}
                />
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
                    <input type="checkbox" checked={profile.safety[key] === true} onChange={(e) => flag(key, e.target.checked as never)} />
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
          ) : null}

          {step === 2 ? (
            <div className="stack">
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
                    checked={state.consent.adult_managed}
                    onChange={(e) => dispatch({ type: 'consent', consent: { ...state.consent, adult_managed: e.target.checked } })}
                  />
                  {tr('An adult manages this household profile')}
                </label>
                <label className="check">
                  <input
                    type="checkbox"
                    checked={state.consent.allow_remote}
                    onChange={(e) => dispatch({ type: 'consent', consent: { ...state.consent, allow_remote: e.target.checked } })}
                  />
                  {tr('Send a redacted version to the AI provider (names, numbers and health words are removed first)')}
                </label>
                <div className="actions">
                  <Button variant="primary" onClick={interpret} loading={busy} disabled={text.trim() === ''}>
                    {busy ? t('loading', lang) : tr('Interpret')}
                  </Button>
                </div>
                {error ? (
                  <Banner tone="error">{tr('Could not interpret ({error}). Add the times on the next step.', { error })}</Banner>
                ) : null}
                {result && result.mode === 'model' && result.proposal ? (
                  <ProposalCard
                    proposal={result.proposal}
                    onConfirm={confirmProposal}
                    onEdit={() => {
                      setResult(null);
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
              <section className="card card--flat" aria-labelledby="home-h">
                <h3 id="home-h">{tr('Your home')}</h3>
                <div className="section">
                  <label className="field">
                    <span>{tr('Cooking fuel in use')}</span>
                    <select
                      value={profile.current_fuel}
                      onChange={(e) => update({ current_fuel: e.target.value as ProfileData['current_fuel'] })}
                    >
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
                      {tr(
                        'Is anyone here more sensitive to smoke (a young child, an older adult, asthma, heart or lung illness, pregnancy)?',
                      )}
                    </span>
                    <select
                      value={profile.risk_group}
                      onChange={(e) => update({ risk_group: e.target.value as ProfileData['risk_group'] })}
                    >
                      <option value="unknown">{tr('Not sure')}</option>
                      <option value="vulnerable">{tr('Yes')}</option>
                      <option value="general">{tr('No')}</option>
                    </select>
                  </label>
                </div>
              </section>
            </div>
          ) : null}

          {step === 3 ? (
            <div className="stack">
              {result && result.mode === 'model' && result.proposal ? (
                <ProposalCard proposal={result.proposal} onConfirm={confirmProposal} onEdit={() => go(step - 1)} />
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
                        <Button small variant="secondary" onClick={() => editDay({ ...day, errand: { ...day.errand, start: s.time } })}>
                          {tr('Use {time} as the errand start', { time: s.time })}
                        </Button>
                        <Button small variant="secondary" onClick={() => editDay({ ...day, pickup: { ...day.pickup, start: s.time } })}>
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
                  {timeField('Usual start', day.errand.start, (v) => editDay({ ...day, errand: { ...day.errand, start: v } }))}
                  {minutesField(day.errand.duration, (v) => editDay({ ...day, errand: { ...day.errand, duration: v } }))}
                  {timeField('It can move between', day.errand.from, (v) => editDay({ ...day, errand: { ...day.errand, from: v } }))}
                  {timeField('and', day.errand.to, (v) => editDay({ ...day, errand: { ...day.errand, to: v } }))}
                </div>
                <label className="check">
                  <input
                    type="checkbox"
                    checked={day.errand.strenuous}
                    onChange={(e) => editDay({ ...day, errand: { ...day.errand, strenuous: e.target.checked } })}
                  />
                  {tr('It is strenuous exercise (running, sport)')}
                </label>
                <label className="field">
                  <span>{tr('How do you go?')}</span>
                  <select
                    value={day.errand.mode}
                    onChange={(e) => editDay({ ...day, errand: { ...day.errand, mode: e.target.value as DayDraft['errand']['mode'] } })}
                  >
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
                  {timeField('Starts at', day.pickup.start, (v) => editDay({ ...day, pickup: { ...day.pickup, start: v } }))}
                  {minutesField(day.pickup.duration, (v) => editDay({ ...day, pickup: { ...day.pickup, duration: v } }))}
                </div>
              </fieldset>
              <p className="meta">
                {tr('Leave anything blank that does not apply: the plan says what it cannot compare instead of guessing.')}
              </p>
            </div>
          ) : null}
        </div>
        <div className="step-actions">
          {step > 0 ? (
            <Button variant="secondary" onClick={() => go(step - 1)}>
              {tr('Back')}
            </Button>
          ) : (
            <span />
          )}
          {step < STEPS.length - 1 ? (
            <Button variant="primary" icon={canContinue ? undefined : Lock} disabled={!canContinue} onClick={() => go(step + 1)}>
              {tr('Continue')}
            </Button>
          ) : (
            <Button
              variant="primary"
              disabled={!allAnswered(answered, profile.safety.burning_now) || !safetyOk}
              onClick={() => {
                dispatch({ type: 'ready' });
                navigate('today');
              }}
            >
              {tr('Build my plan')}
            </Button>
          )}
        </div>
      </section>
    </>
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
