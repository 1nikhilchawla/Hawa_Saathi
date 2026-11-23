/**
 * Ask: grounded answers from the vetted corpus, a fixed FAQ, or an honest abstention.
 * A pasted notice is sent only as untrusted text and can never become a source.
 */
import { useState } from 'react';
import { ApiError, fetchAI, type AIResult } from './api';
import { limit, t } from './copy';
import { assessSafety } from './safety';
import type { ScreenProps } from './state';
import { AiLines } from './Today';

const EXAMPLES = ['Paudhe se dhuaan saaf?', 'Does a HEPA filter remove CO gas?', 'What does the GRAP stage order say?'];

/** The Ask screen. */
export default function Ask({ state, dispatch, navigate }: ScreenProps) {
  const lang = state.request.profile.language;
  const [question, setQuestion] = useState('');
  const [notice, setNotice] = useState('');
  const [result, setResult] = useState<AIResult | null>(null);
  const [status, setStatus] = useState<'idle' | 'loading' | 'error'>('idle');

  async function ask(text: string) {
    const gate = assessSafety(state.request.profile.safety, text, state.request.profile.ventilation);
    if (gate.state !== 'clear') {
      dispatch({ type: 'safety', result: gate });
      navigate('help');
      return;
    }
    setStatus('loading');
    try {
      setResult(
        await fetchAI('ask', {
          question: text,
          pasted_notice: notice.trim() === '' ? null : notice,
          language: lang,
          locality: state.request.profile.locality,
          as_of: state.request.context.as_of,
          consent: state.consent,
          safety: state.request.profile.safety,
          ventilation: state.request.profile.ventilation,
        }),
      );
      setStatus('idle');
    } catch (exc) {
      setStatus(exc instanceof ApiError ? 'error' : 'error');
    }
  }

  return (
    <>
      <h1>{t('navAsk', lang)}</h1>
      <section className="card" aria-labelledby="ask-h">
        <h2 id="ask-h">Ask about smoke and smog</h2>
        <p>Try an example:</p>
        <div className="row">
          {EXAMPLES.map((example) => (
            <button
              key={example}
              type="button"
              onClick={() => {
                setQuestion(example);
                void ask(example);
              }}
            >
              {example}
            </button>
          ))}
        </div>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void ask(question);
          }}
        >
          <label htmlFor="question">Your question</label>
          <input id="question" maxLength={limit('text_cap')} value={question} onChange={(e) => setQuestion(e.target.value)} required />
          <label htmlFor="notice">Pasted notice (optional, treated as unverified)</label>
          <textarea id="notice" maxLength={limit('notice_cap')} value={notice} onChange={(e) => setNotice(e.target.value)} rows={3} />
          <button type="submit" disabled={status === 'loading'}>
            {status === 'loading' ? t('loading', lang) : 'Ask'}
          </button>
        </form>
        {status === 'error' ? <p role="status">The answer could not be fetched. Help still works offline.</p> : null}
        {result ? <AiLines result={result} /> : null}
      </section>
    </>
  );
}
