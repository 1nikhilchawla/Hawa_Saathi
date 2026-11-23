/**
 * Household: a 4-step guided flow (Safety → Language & place → Your day → Events) in one route.
 * Safety must be answered first; any combustion or red-flag answer jumps straight to Help.
 */
import { Check, CircleHelp, CookingPot, Flame, Fuel, Heater, Lock, Pin, Sparkles, type LucideIcon } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { ApiError, fetchAI, type AIResult, type Profile as ProfileData, type SafetyFlagsBody } from './api';
import { Stepper } from './components/Stepper';
import { Banner, Button, ChoiceTile, StateChip } from './components/ui';
import { limit, t } from './copy';
import { assessSafety } from './safety';
import type { ScreenProps } from './state';

const STEPS = ['Safety', 'Language & place', 'Your day', 'Events'];
const EXAMPLE = 'School ki chhutti fixed hai, samaan baad mein';
const BURNING: { value: SafetyFlagsBody['burning_now']; label: string; hint: string; icon: LucideIcon }[] = [
  { value: 'none', label: 'Nothing is burning indoors', hint: 'No fire, stove or heater on inside', icon: Check },
  { value: 'charcoal', label: 'Angithi / charcoal', hint: 'Coal or charcoal burning in a room', icon: Flame },
  { value: 'biomass', label: 'Chulha / wood or dung', hint: 'Cooking fire inside the home', icon: CookingPot },
  { value: 'gas_heater', label: 'Gas heater', hint: 'A heater burning gas', icon: Heater },
  { value: 'kerosene', label: 'Kerosene heater or stove', hint: 'Mitti ka tel heater or stove', icon: Fuel },
  { value: 'unknown', label: 'Not sure', hint: 'We will ask one more question', icon: CircleHelp },
];
const SYMPTOMS: [keyof SafetyFlagsBody, string][] = [
  ['suspected_co', 'Fumes or suspected carbon monoxide'],
  ['blue_lips', 'Blue or grey lips'],
  ['severe_breathlessness', 'Severe or worsening trouble breathing'],
  ['child_distress', 'A child struggling to breathe or with chest indrawing'],
  ['child_fast_at_rest', 'A child breathing fast at rest'],
  ['new_breathlessness', 'New breathlessness'],
];

/** The household screen. */
export default function Profile({ state, dispatch, navigate }: ScreenProps) {
  const profile = state.request.profile;
  const lang = profile.language;
  const [step, setStep] = useState(0);
  const [text, setText] = useState('');
  const [result, setResult] = useState<AIResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const textArea = useRef<HTMLTextAreaElement>(null);
  const moved = useRef(false);
  const gate = assessSafety(profile.safety, '', profile.ventilation);

  useEffect(() => {
    if (moved.current) heading.current?.focus();
  }, [step]);

  function go(next: number) {
    moved.current = true;
    setStep(next);
  }

  function update(changes: Partial<ProfileData>) {
    const next = { ...profile, ...changes };
    const result = assessSafety(next.safety, '', next.ventilation);
    dispatch({ type: 'profile', changes });
    dispatch({ type: 'safety', result });
    if (result.state === 'emergency' || result.state === 'urgent') navigate('help');
  }

  function flag<K extends keyof SafetyFlagsBody>(key: K, value: SafetyFlagsBody[K]) {
    update({ safety: { ...profile.safety, [key]: value } });
  }

  async function interpret() {
    const textGate = assessSafety(profile.safety, text, profile.ventilation);
    dispatch({ type: 'safety', result: textGate });
    if (textGate.state !== 'clear') {
      navigate('help');
      return;
    }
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
    const all = [...profile.fixed, ...profile.flexible];
    const fixedKinds = proposal.fixed as string[];
    const flexibleKinds = proposal.flexible as string[];
    const fixed = all.filter((e) => fixedKinds.includes(e.kind) || (!flexibleKinds.includes(e.kind) && profile.fixed.includes(e)));
    const flexible = all.filter((e) => !fixed.includes(e));
    const changes: Partial<ProfileData> = { fixed, flexible };
    if (proposal.fuel !== 'unknown') changes.current_fuel = proposal.fuel as ProfileData['current_fuel'];
    if (proposal.room !== 'unknown') changes.room = proposal.room as ProfileData['room'];
    if (proposal.budget !== 'unknown') changes.budget = proposal.budget as ProfileData['budget'];
    update(changes);
    setResult(null);
  }

  const windows = state.request.inputs.event_windows;
  const safetyOk = gate.state === 'clear';
  const stepTitle = STEPS[step] ?? '';
  return (
    <>
      <div className="page-head">
        <h1>{t('navProfile', lang)}</h1>
        <p>Four short steps. Safety comes first; nothing you type is stored after you leave.</p>
      </div>
      <Stepper steps={STEPS} current={step} />
      <section className="card" aria-labelledby="step-h">
        <h2 id="step-h" ref={heading} tabIndex={-1}>
          {stepTitle}
        </h2>
        <div className="section">
          {step === 0 ? (
            <>
              <fieldset>
                <legend>Is any fuel burning indoors right now?</legend>
                <div className="choices">
                  {BURNING.map((option) => (
                    <ChoiceTile
                      key={option.value}
                      name="burning"
                      checked={profile.safety.burning_now === option.value}
                      onChange={() => flag('burning_now', option.value)}
                      icon={option.icon}
                      label={option.label}
                      hint={option.hint}
                    />
                  ))}
                </div>
              </fieldset>
              <fieldset>
                <legend>Is that room closed right now?</legend>
                {(['open', 'closed', 'unknown'] as const).map((value) => (
                  <label key={value} className="check">
                    <input
                      type="radio"
                      name="ventilation"
                      checked={profile.ventilation === value}
                      onChange={() => update({ ventilation: value })}
                    />
                    {value === 'open' ? 'Air can move (door or window open)' : value === 'closed' ? 'Closed' : 'Not sure'}
                  </label>
                ))}
              </fieldset>
              <fieldset>
                <legend>Is any of this happening now?</legend>
                {SYMPTOMS.map(([key, label]) => (
                  <label key={key} className="check">
                    <input type="checkbox" checked={profile.safety[key] === true} onChange={(e) => flag(key, e.target.checked as never)} />
                    {label}
                  </label>
                ))}
                <label className="check">
                  <input
                    type="checkbox"
                    checked={profile.safety.chest_pain === 'new_or_concerning'}
                    onChange={(e) => flag('chest_pain', e.target.checked ? 'new_or_concerning' : 'none')}
                  />
                  New or worrying chest pain
                </label>
              </fieldset>
              {!safetyOk ? (
                <Banner tone="warn">Please answer the safety question clearly before planning. Get help stays one tap away.</Banner>
              ) : null}
            </>
          ) : null}

          {step === 1 ? (
            <>
              <label className="field">
                <span>Language</span>
                <select value={lang} onChange={(e) => update({ language: e.target.value as ProfileData['language'] })}>
                  <option value="en">English</option>
                  <option value="hi" lang="hi">
                    हिंदी (Hindi)
                  </option>
                  <option value="pa" lang="pa">
                    ਪੰਜਾਬੀ (Punjabi — English text shown)
                  </option>
                </select>
              </label>
              <label className="field">
                <span>Locality</span>
                <select value={profile.locality} onChange={(e) => update({ locality: e.target.value })}>
                  <option value="anand_vihar">Anand Vihar, Delhi</option>
                  <option value="other">Another locality (no station mapped)</option>
                </select>
              </label>
            </>
          ) : null}

          {step === 2 ? (
            <div className="stack">
              <section className="card card--flat" aria-labelledby="describe-h">
                <h3 id="describe-h">Tell us about your day (Hindi, Hinglish or English)</h3>
                <label className="field section">
                  <span>What is fixed and what can move?</span>
                  <textarea ref={textArea} maxLength={limit('text_cap')} value={text} onChange={(e) => setText(e.target.value)} rows={3} />
                </label>
                <div className="pills">
                  <button type="button" className="pill" onClick={() => setText(EXAMPLE)}>
                    <Sparkles size={14} aria-hidden="true" />
                    Example: {EXAMPLE}
                  </button>
                </div>
                <label className="check section">
                  <input
                    type="checkbox"
                    checked={state.consent.adult_managed}
                    onChange={(e) => dispatch({ type: 'consent', consent: { ...state.consent, adult_managed: e.target.checked } })}
                  />
                  An adult manages this household profile
                </label>
                <label className="check">
                  <input
                    type="checkbox"
                    checked={state.consent.allow_remote}
                    onChange={(e) => dispatch({ type: 'consent', consent: { ...state.consent, allow_remote: e.target.checked } })}
                  />
                  Send a redacted version to the AI provider (names, numbers and health words are removed first)
                </label>
                <div className="actions">
                  <Button variant="primary" onClick={interpret} loading={busy} disabled={text.trim() === ''}>
                    {busy ? t('loading', lang) : 'Interpret'}
                  </Button>
                </div>
                {error ? <Banner tone="error">Could not interpret ({error}). Use the fields below.</Banner> : null}
                {result && result.mode === 'model' && result.proposal ? (
                  <div className="card card--flat section" role="status">
                    <StateChip state="simulated" label="AI suggestion · please confirm" />
                    <ul className="section stack-sm">
                      <li>Fixed: {(result.proposal.fixed as string[]).join(', ') || 'none'}</li>
                      <li>Can move: {(result.proposal.flexible as string[]).join(', ') || 'none'}</li>
                      <li>Fuel: {String(result.proposal.fuel)}</li>
                      <li>Room: {String(result.proposal.room)}</li>
                      <li>Budget: {String(result.proposal.budget)}</li>
                    </ul>
                    <div className="actions">
                      <Button variant="primary" onClick={confirmProposal}>
                        Confirm these cards
                      </Button>
                      <Button
                        variant="tertiary"
                        onClick={() => {
                          setResult(null);
                          textArea.current?.focus();
                        }}
                      >
                        Edit
                      </Button>
                    </div>
                  </div>
                ) : null}
                {result && result.mode !== 'model' ? (
                  <Banner tone="info">Using the fields below (standard template: {result.reason ?? result.mode}).</Banner>
                ) : null}
              </section>
              <section className="card card--flat" aria-labelledby="home-h">
                <h3 id="home-h">Your home</h3>
                <div className="section">
                  <label className="field">
                    <span>Cooking fuel in use</span>
                    <select
                      value={profile.current_fuel}
                      onChange={(e) => update({ current_fuel: e.target.value as ProfileData['current_fuel'] })}
                    >
                      <option value="lpg">LPG</option>
                      <option value="solid">Traditional solid fuel</option>
                      <option value="mixed">Both LPG and solid fuel</option>
                      <option value="electric">Electric</option>
                      <option value="unknown">Not sure</option>
                    </select>
                  </label>
                  <label className="field">
                    <span>Rooms</span>
                    <select value={profile.room} onChange={(e) => update({ room: e.target.value as ProfileData['room'] })}>
                      <option value="single">One room</option>
                      <option value="multiple">More than one room</option>
                      <option value="unknown">Not sure</option>
                    </select>
                  </label>
                  <label className="field">
                    <span>Budget for changes</span>
                    <select value={profile.budget} onChange={(e) => update({ budget: e.target.value as ProfileData['budget'] })}>
                      <option value="zero">Nothing to spend</option>
                      <option value="flexible">Some flexibility</option>
                      <option value="unknown">Not sure</option>
                    </select>
                  </label>
                </div>
              </section>
            </div>
          ) : null}

          {step === 3 ? (
            <ol className="timeline">
              {windows.map((w) => {
                const fixed = profile.fixed.some((e) => e.id === w.event);
                return (
                  <li key={w.event}>
                    <div className="stack-sm">
                      <p>
                        {fixed ? <Pin size={16} aria-hidden="true" /> : null}{' '}
                        <strong>{w.event === 'pickup' ? 'School pickup' : 'Errand'}</strong>{' '}
                        <StateChip state={fixed ? 'fixed' : 'estimated'} label={fixed ? 'Fixed' : 'Can move'} />
                      </p>
                      <label className="field">
                        <span>Starts at</span>
                        <input
                          type="time"
                          value={w.start}
                          step={900}
                          onChange={(e) => dispatch({ type: 'times', event: w.event, start: e.target.value })}
                        />
                      </label>
                    </div>
                  </li>
                );
              })}
            </ol>
          ) : null}
        </div>
        <div className="step-actions">
          {step > 0 ? (
            <Button variant="secondary" onClick={() => go(step - 1)}>
              Back
            </Button>
          ) : (
            <span />
          )}
          {step < STEPS.length - 1 ? (
            <Button variant="primary" icon={safetyOk ? undefined : Lock} disabled={!safetyOk} onClick={() => go(step + 1)}>
              Continue
            </Button>
          ) : (
            <Button variant="primary" onClick={() => navigate('today')}>
              Build my plan
            </Button>
          )}
        </div>
      </section>
    </>
  );
}
