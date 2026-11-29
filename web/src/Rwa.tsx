/**
 * RWA notice: a printed-notice preview built only from approved public facts the secretary
 * ticks (station reading, recorded GRAP order, a free step). Nothing is sent; the secretary
 * copies the text after reading it. Works before any household is set up.
 */
import { Copy, Lock } from 'lucide-react';
import { useEffect, useState } from 'react';
import { fetchAI, type AIResult } from './api';
import { AiBadge } from './components/AiBadge';
import { Banner, Button, StateChip, Toast } from './components/ui';
import { langAttr, t } from './copy';
import { useT } from './i18n';
import { localityOptions } from './localities';
import type { ScreenProps } from './state';

const DATES = [
  { value: '2026-11-12', label: 'Recorded day (Stage III in force)' },
  { value: '2026-11-18', label: 'After the revocation order' },
];
type Fact = 'local_pm' | 'order_asof' | 'free_action';
const CHOICES: { id: Fact; label: string }[] = [
  { id: 'local_pm', label: 'Station reading' },
  { id: 'order_asof', label: 'Recorded GRAP order' },
  { id: 'free_action', label: 'A free, no-spend step' },
];
const FACT_NAMES: Record<string, string> = {
  replay_label: 'Recorded-day label',
  order_asof: 'Dated GRAP order',
  local_pm: 'Station reading',
  free_action: 'One free action',
  verify_notice: 'Where to verify',
};

/** Locality of the example notice shown before any choice (the recorded station). */
const EXAMPLE_LOCALITY = 'anand_vihar';

/** The RWA notice screen. */
export default function Rwa({ state, dispatch }: ScreenProps) {
  const lang = state.request.profile.language;
  const [asOf, setAsOf] = useState(DATES[0]!.value);
  const [status, setStatus] = useState<'idle' | 'loading' | 'error'>('idle');
  const [toast, setToast] = useState<string | null>(null);
  const [place, setPlace] = useState(state.answered.locality ? state.request.profile.locality : '');
  const [noticeLang, setNoticeLang] = useState<'en' | 'hi'>(lang === 'hi' ? 'hi' : 'en');
  const [include, setInclude] = useState<Fact[]>(CHOICES.map((c) => c.id));
  const tr = useT();
  const [example, setExample] = useState<AIResult | null>(null);
  // Before any choice, show a template notice for the example locality and label it as an example.
  // No household data and no consent are sent, so the server never calls a model for it.
  useEffect(() => {
    if (state.notice !== null) return undefined;
    let live = true;
    fetchAI('notice', {
      as_of: DATES[0]!.value,
      locality: EXAMPLE_LOCALITY,
      language: noticeLang,
      consent: { adult_managed: false, allow_remote: false },
      safety: null,
      ventilation: 'unknown',
      include: null,
    })
      .then((result) => {
        if (live) setExample(result);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [state.notice, noticeLang]);
  const isExample = state.notice === null && example !== null;
  const notice = state.notice ?? example;

  async function draft() {
    const generation = state.generation;
    setStatus('loading');
    setToast(null);
    try {
      const result = await fetchAI('notice', {
        as_of: asOf,
        locality: place,
        language: noticeLang,
        consent: state.consent,
        safety: state.answered.burning ? state.request.profile.safety : null,
        ventilation: state.answered.ventilation ? state.request.profile.ventilation : 'unknown',
        include,
      });
      dispatch({ type: 'notice', result, generation });
      setStatus('idle');
    } catch {
      setStatus('error');
    }
  }

  async function copy() {
    if (!notice) return;
    await navigator.clipboard.writeText(notice.rendered.map((line) => line.text).join('\n'));
    setToast(tr('Copied. Nothing was sent.'));
  }

  const [headline, ...body] = notice?.rendered ?? [];
  const facts = notice ? notice.candidate_ids.filter((id) => id in FACT_NAMES) : [];
  return (
    <>
      <div className="page-head">
        <h1>{t('navRwa', lang)}</h1>
        <p>
          {tr(
            'Draft a housing-society notice from approved public facts: the station reading, the dated order, one free action and where to verify.',
          )}
        </p>
      </div>
      <section className="card" aria-labelledby="rwa-h">
        <h2 id="rwa-h">{tr('Draft a notice')}</h2>
        <div className="inline-fields section">
          <label className="field">
            <span>{tr('Locality')}</span>
            <select value={place} onChange={(e) => setPlace(e.target.value)}>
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
            <span>{tr('Date')}</span>
            <select value={asOf} onChange={(e) => setAsOf(e.target.value)}>
              {DATES.map((d) => (
                <option key={d.value} value={d.value}>
                  {tr(d.label)}
                </option>
              ))}
            </select>
          </label>
        </div>
        <fieldset className="section">
          <legend>{tr('Include')}</legend>
          {CHOICES.map((choice) => (
            <label key={choice.id} className="check">
              <input
                type="checkbox"
                value={choice.id}
                checked={include.includes(choice.id)}
                onChange={(e) => setInclude(e.target.checked ? [...include, choice.id] : include.filter((id) => id !== choice.id))}
              />
              {tr(choice.label)}
            </label>
          ))}
        </fieldset>
        <div className="lang section" role="group" aria-label={tr('Notice language')}>
          <button type="button" aria-pressed={noticeLang === 'en'} onClick={() => setNoticeLang('en')} lang="en">
            English
          </button>
          <button type="button" aria-pressed={noticeLang === 'hi'} onClick={() => setNoticeLang('hi')} lang="hi">
            हिन्दी
          </button>
        </div>
        <div className="actions">
          <Button variant="primary" onClick={draft} loading={status === 'loading'} disabled={place === ''}>
            {status === 'loading' ? t('loading', lang) : tr('Draft notice')}
          </Button>
        </div>
        <p className="missing-note section">
          <Lock size={16} aria-hidden="true" /> {tr('Only public information appears in the notice. No household details are included.')}
        </p>
      </section>
      {status === 'error' ? <Banner tone="error">{tr('The preview could not be drafted.')}</Banner> : null}
      {notice && headline ? (
        <section className="section" aria-labelledby="preview-h">
          <h2 id="preview-h" className="visually-hidden">
            {tr('Notice preview')}
          </h2>
          <div className="pills" aria-label={tr('Facts included')}>
            {facts.map((id) => (
              <StateChip key={id} state="archived" label={FACT_NAMES[id] ?? id} />
            ))}
          </div>
          <p className="section">
            {isExample ? <StateChip state="simulated" label="Example notice" /> : null} <AiBadge result={notice} />
          </p>
          <article className="notice-sheet section" aria-label={tr('Notice')}>
            <h2 lang={langAttr(headline.lang)}>{headline.text}</h2>
            {body.map((line, index) => (
              <p
                key={index}
                lang={langAttr(line.lang)}
                className={index === 0 && line.text.startsWith('Recorded on a past day') ? 'replay-label' : undefined}
              >
                {line.text}
              </p>
            ))}
          </article>
          <div className="actions">
            <Button variant="primary" icon={Copy} onClick={copy}>
              {tr('Copy notice')}
            </Button>
            <Toast message={toast} />
          </div>
        </section>
      ) : null}
    </>
  );
}
