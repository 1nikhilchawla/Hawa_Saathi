/**
 * RWA notice: a printed-notice preview built only from approved public facts. Nothing is sent;
 * the secretary copies the text after reading it.
 */
import { Copy, Lock } from 'lucide-react';
import { useState } from 'react';
import { fetchAI } from './api';
import { Banner, Button, StateChip, Toast } from './components/ui';
import { langAttr, t } from './copy';
import type { ScreenProps } from './state';

const DATES = [
  { value: '2026-11-12', label: 'Replay day (Stage III in force)' },
  { value: '2026-11-18', label: 'After the revocation order' },
];
const FACT_NAMES: Record<string, string> = {
  replay_label: 'Historical replay label',
  order_asof: 'Dated GRAP order',
  local_pm: 'Station reading',
  free_action: 'One free action',
  verify_notice: 'Where to verify',
};

/** The RWA notice screen. */
export default function Rwa({ state, dispatch }: ScreenProps) {
  const lang = state.request.profile.language;
  const [asOf, setAsOf] = useState(DATES[0]!.value);
  const [status, setStatus] = useState<'idle' | 'loading' | 'error'>('idle');
  const [toast, setToast] = useState<string | null>(null);
  const notice = state.notice;

  async function draft() {
    setStatus('loading');
    setToast(null);
    try {
      const result = await fetchAI('notice', {
        as_of: asOf,
        locality: state.request.profile.locality,
        language: lang,
        consent: state.consent,
        safety: state.request.profile.safety,
        ventilation: state.request.profile.ventilation,
      });
      dispatch({ type: 'notice', result });
      setStatus('idle');
    } catch {
      setStatus('error');
    }
  }

  async function copy() {
    if (!notice) return;
    await navigator.clipboard.writeText(notice.rendered.map((line) => line.text).join('\n'));
    setToast('Copied. Nothing was sent.');
  }

  const [headline, ...body] = notice?.rendered ?? [];
  const facts = notice ? notice.candidate_ids.filter((id) => id in FACT_NAMES) : [];
  return (
    <>
      <div className="page-head">
        <h1>{t('navRwa', lang)}</h1>
        <p>
          Draft a housing-society notice from approved public facts: the station reading, the dated order, one free action and where to
          verify.
        </p>
      </div>
      <section className="card" aria-labelledby="rwa-h">
        <h2 id="rwa-h">Draft a notice</h2>
        <div className="inline-fields section">
          <label className="field">
            <span>Date</span>
            <select value={asOf} onChange={(e) => setAsOf(e.target.value)}>
              {DATES.map((d) => (
                <option key={d.value} value={d.value}>
                  {d.label}
                </option>
              ))}
            </select>
          </label>
          <Button variant="primary" onClick={draft} loading={status === 'loading'}>
            {status === 'loading' ? t('loading', lang) : 'Draft preview'}
          </Button>
        </div>
        <p className="missing-note section">
          <Lock size={16} aria-hidden="true" /> No household details are included.
        </p>
      </section>
      {status === 'error' ? <Banner tone="error">The preview could not be drafted.</Banner> : null}
      {notice && headline ? (
        <section className="section" aria-labelledby="preview-h">
          <h2 id="preview-h" className="visually-hidden">
            Notice preview
          </h2>
          <div className="pills" aria-label="Facts included">
            {facts.map((id) => (
              <StateChip key={id} state="archived" label={FACT_NAMES[id] ?? id} />
            ))}
          </div>
          <article className="notice-sheet section" aria-label="Notice">
            <h2 lang={langAttr(headline.lang)}>{headline.text}</h2>
            {body.map((line, index) => (
              <p
                key={index}
                lang={langAttr(line.lang)}
                className={index === 0 && line.text.startsWith('Historical replay') ? 'replay-label' : undefined}
              >
                {line.text}
              </p>
            ))}
          </article>
          <div className="actions">
            <Button variant="primary" icon={Copy} onClick={copy}>
              Copy notice
            </Button>
            <Toast message={toast} />
          </div>
        </section>
      ) : null}
    </>
  );
}
