/**
 * My household: safety questions first, then language, locality, an optional AI-interpreted
 * description (confirmed field by field), event times from time widgets, fuel, room and budget.
 */
import { useState } from 'react';
import { ApiError, fetchAI, type AIResult, type Profile as ProfileData, type SafetyFlagsBody } from './api';
import { limit, t } from './copy';
import { assessSafety } from './safety';
import type { ScreenProps } from './state';

const BURNING: [SafetyFlagsBody['burning_now'], string][] = [
  ['none', 'Nothing is burning indoors'],
  ['charcoal', 'Angithi / charcoal'],
  ['biomass', 'Chulha / wood or dung'],
  ['gas_heater', 'Gas heater'],
  ['kerosene', 'Kerosene heater or stove'],
  ['unknown', 'Not sure'],
];
const SYMPTOMS: [keyof SafetyFlagsBody, string][] = [
  ['suspected_co', 'Fumes or suspected carbon monoxide'],
  ['blue_lips', 'Blue or grey lips'],
  ['severe_breathlessness', 'Severe or worsening trouble breathing'],
  ['child_distress', 'A child struggling to breathe or with chest indrawing'],
  ['child_fast_at_rest', 'A child breathing fast at rest'],
  ['new_breathlessness', 'New breathlessness'],
];

/** The household profile screen. */
export default function Profile({ state, dispatch, navigate }: ScreenProps) {
  const profile = state.request.profile;
  const lang = profile.language;
  const [text, setText] = useState('');
  const [result, setResult] = useState<AIResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function update(changes: Partial<ProfileData>) {
    const next = { ...profile, ...changes };
    const gate = assessSafety(next.safety, '', next.ventilation);
    dispatch({ type: 'profile', changes });
    dispatch({ type: 'safety', result: gate });
    if (gate.state === 'emergency' || gate.state === 'urgent') navigate('help');
  }

  function flag<K extends keyof SafetyFlagsBody>(key: K, value: SafetyFlagsBody[K]) {
    update({ safety: { ...profile.safety, [key]: value } });
  }

  async function interpret() {
    const gate = assessSafety(profile.safety, text, profile.ventilation);
    dispatch({ type: 'safety', result: gate });
    if (gate.state !== 'clear') {
      navigate('help');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const confirmedFixed = profile.fixed.map((e) => e.kind);
      setResult(
        await fetchAI('profile', {
          text,
          language: lang,
          consent: state.consent,
          safety: profile.safety,
          ventilation: profile.ventilation,
          confirmed_fixed: confirmedFixed,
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
  return (
    <>
      <h1>{t('navProfile', lang)}</h1>
      <section className="card" aria-labelledby="safety-h">
        <h2 id="safety-h">Safety first</h2>
        <fieldset>
          <legend>Is any fuel burning indoors right now?</legend>
          {BURNING.map(([value, label]) => (
            <label key={value} className="choice">
              <input
                type="radio"
                name="burning"
                checked={profile.safety.burning_now === value}
                onChange={() => flag('burning_now', value)}
              />
              {label}
            </label>
          ))}
        </fieldset>
        <fieldset>
          <legend>Is that room closed right now?</legend>
          {(['open', 'closed', 'unknown'] as const).map((value) => (
            <label key={value} className="choice">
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
            <label key={key} className="choice">
              <input type="checkbox" checked={profile.safety[key] === true} onChange={(e) => flag(key, e.target.checked as never)} />
              {label}
            </label>
          ))}
          <label className="choice">
            <input
              type="checkbox"
              checked={profile.safety.chest_pain === 'new_or_concerning'}
              onChange={(e) => flag('chest_pain', e.target.checked ? 'new_or_concerning' : 'none')}
            />
            New or worrying chest pain
          </label>
        </fieldset>
      </section>

      <section className="card" aria-labelledby="where-h">
        <h2 id="where-h">Language and place</h2>
        <label>
          Language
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
        <label>
          Locality
          <select value={profile.locality} onChange={(e) => update({ locality: e.target.value })}>
            <option value="anand_vihar">Anand Vihar, Delhi</option>
            <option value="other">Another locality (no station mapped)</option>
          </select>
        </label>
      </section>

      <section className="card" aria-labelledby="describe-h">
        <h2 id="describe-h">Describe your day (optional)</h2>
        <label htmlFor="describe">In Hindi, Hinglish or English: what is fixed and what can move?</label>
        <textarea id="describe" maxLength={limit('text_cap')} value={text} onChange={(e) => setText(e.target.value)} rows={3} />
        <label className="choice">
          <input
            type="checkbox"
            checked={state.consent.adult_managed}
            onChange={(e) => dispatch({ type: 'consent', consent: { ...state.consent, adult_managed: e.target.checked } })}
          />
          An adult manages this household profile
        </label>
        <label className="choice">
          <input
            type="checkbox"
            checked={state.consent.allow_remote}
            onChange={(e) => dispatch({ type: 'consent', consent: { ...state.consent, allow_remote: e.target.checked } })}
          />
          Send a redacted version to the AI provider (names, numbers and health words are removed first)
        </label>
        <button type="button" onClick={interpret} disabled={busy || text.trim() === ''}>
          {busy ? t('loading', lang) : 'Interpret'}
        </button>
        {error ? <p role="status">Could not interpret ({error}). Use the form below.</p> : null}
        {result && result.mode === 'model' && result.proposal ? (
          <div className="card proposal" role="status">
            <h3>Please confirm</h3>
            <ul>
              <li>Fixed: {(result.proposal.fixed as string[]).join(', ') || 'none'}</li>
              <li>Can move: {(result.proposal.flexible as string[]).join(', ') || 'none'}</li>
              <li>Fuel: {String(result.proposal.fuel)}</li>
              <li>Room: {String(result.proposal.room)}</li>
              <li>Budget: {String(result.proposal.budget)}</li>
            </ul>
            <button type="button" onClick={confirmProposal}>
              Confirm these cards
            </button>
          </div>
        ) : null}
        {result && result.mode !== 'model' ? (
          <p role="status">Using the form below (standard template: {result.reason ?? result.mode}).</p>
        ) : null}
      </section>

      <section className="card" aria-labelledby="events-h">
        <h2 id="events-h">Your events</h2>
        {windows.map((w) => {
          const fixed = profile.fixed.some((e) => e.id === w.event);
          return (
            <label key={w.event}>
              {w.event === 'pickup' ? 'School pickup' : 'Errand'} starts at ({fixed ? 'fixed' : 'can move'})
              <input
                type="time"
                value={w.start}
                step={900}
                onChange={(e) => dispatch({ type: 'times', event: w.event, start: e.target.value })}
              />
            </label>
          );
        })}
        <label>
          Cooking fuel in use
          <select value={profile.current_fuel} onChange={(e) => update({ current_fuel: e.target.value as ProfileData['current_fuel'] })}>
            <option value="lpg">LPG</option>
            <option value="solid">Traditional solid fuel</option>
            <option value="mixed">Both LPG and solid fuel</option>
            <option value="electric">Electric</option>
            <option value="unknown">Not sure</option>
          </select>
        </label>
        <label>
          Rooms
          <select value={profile.room} onChange={(e) => update({ room: e.target.value as ProfileData['room'] })}>
            <option value="single">One room</option>
            <option value="multiple">More than one room</option>
            <option value="unknown">Not sure</option>
          </select>
        </label>
        <label>
          Budget for changes
          <select value={profile.budget} onChange={(e) => update({ budget: e.target.value as ProfileData['budget'] })}>
            <option value="zero">Nothing to spend</option>
            <option value="flexible">Some flexibility</option>
            <option value="unknown">Not sure</option>
          </select>
        </label>
        <button type="button" className="primary" onClick={() => navigate('today')}>
          Build my plan
        </button>
      </section>
    </>
  );
}
