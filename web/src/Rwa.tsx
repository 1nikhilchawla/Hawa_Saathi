/**
 * RWA notice: a public preview built only from approved public facts. Nothing is sent; the
 * secretary copies the text after reading it.
 */
import { useState } from 'react';
import { fetchAI } from './api';
import { t } from './copy';
import type { ScreenProps } from './state';
import { AiLines } from './Today';

const DATES = [
  { value: '2026-11-12', label: 'Replay day (Stage III in force)' },
  { value: '2026-11-18', label: 'After the revocation order' },
];

/** The RWA notice screen. */
export default function Rwa({ state, dispatch }: ScreenProps) {
  const lang = state.request.profile.language;
  const [asOf, setAsOf] = useState(DATES[0]!.value);
  const [status, setStatus] = useState<'idle' | 'loading' | 'error' | 'copied'>('idle');
  const notice = state.notice;

  async function draft() {
    setStatus('loading');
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
    setStatus('copied');
  }

  return (
    <>
      <h1>{t('navRwa', lang)}</h1>
      <section className="card" aria-labelledby="rwa-h">
        <h2 id="rwa-h">Draft a housing-society notice</h2>
        <p>
          Uses public facts only: the station reading, the dated order, one free action and where to verify. No household details are used.
        </p>
        <label>
          Date
          <select value={asOf} onChange={(e) => setAsOf(e.target.value)}>
            {DATES.map((d) => (
              <option key={d.value} value={d.value}>
                {d.label}
              </option>
            ))}
          </select>
        </label>
        <button type="button" onClick={draft} disabled={status === 'loading'}>
          {status === 'loading' ? t('loading', lang) : 'Draft preview'}
        </button>
        {status === 'error' ? <p role="status">The preview could not be drafted.</p> : null}
        {notice ? (
          <div className="card preview">
            <AiLines result={notice} />
            <button type="button" onClick={copy}>
              Copy notice text
            </button>
            {status === 'copied' ? <p role="status">Copied. Nothing was sent.</p> : null}
          </div>
        ) : null}
      </section>
    </>
  );
}
