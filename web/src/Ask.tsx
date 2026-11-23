/**
 * Ask: chat-style grounded answers from the vetted corpus, a vetted fixed answer, or an honest
 * abstention. A pasted notice is sent only as untrusted text and never becomes a source.
 */
import { MessageCircleQuestion, Send } from 'lucide-react';
import { Suspense, lazy, useState } from 'react';
import { ApiError, fetchAI, type AIResult, type Source } from './api';
import { Banner, Button } from './components/ui';
import { limit, t } from './copy';
import { assessSafety } from './safety';
import type { ScreenProps } from './state';
import { AiLines } from './Today';

const SourceDrawer = lazy(() => import('./components/SourceDrawer'));
const SUGGESTIONS = ['Do plants clean smoke?', 'Paudhe se dhuaan saaf?', 'Does a purifier remove CO?', 'Will schools close?'];

function tagFor(result: AIResult): string {
  if (result.mode === 'abstained') return "We don't have a reliable source for that";
  if (result.reason === 'faq_fixed' || result.reason === 'medicine_fixed') return 'Vetted answer';
  if (result.mode === 'model') return 'AI-written · checked against sources';
  return `From reviewed sources (standard template${result.reason ? `: ${result.reason}` : ''})`;
}

/** The Ask screen. */
export default function Ask({ state, dispatch, navigate }: ScreenProps) {
  const lang = state.request.profile.language;
  const [question, setQuestion] = useState('');
  const [notice, setNotice] = useState('');
  const [result, setResult] = useState<AIResult | null>(null);
  const [status, setStatus] = useState<'idle' | 'loading' | 'error'>('idle');
  const [drawer, setDrawer] = useState<{ source: Source; opener: HTMLButtonElement } | null>(null);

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
      <div className="page-head">
        <h1>{t('navAsk', lang)}</h1>
        <p>Answers come only from reviewed sources. If they do not cover your question, we say so.</p>
      </div>
      <section className="card ask-composer" aria-labelledby="ask-h">
        <h2 id="ask-h">
          <MessageCircleQuestion size={22} aria-hidden="true" /> Ask about smoke and smog
        </h2>
        <div className="pills section" role="group" aria-label="Suggested questions">
          {SUGGESTIONS.map((example) => (
            <button
              key={example}
              type="button"
              className="pill"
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
          className="section"
          onSubmit={(e) => {
            e.preventDefault();
            void ask(question);
          }}
        >
          <div className="ask-form">
            <label className="field">
              <span>Your question</span>
              <input maxLength={limit('text_cap')} value={question} onChange={(e) => setQuestion(e.target.value)} required />
            </label>
            <Button variant="primary" type="submit" icon={Send} loading={status === 'loading'}>
              {status === 'loading' ? t('loading', lang) : 'Ask'}
            </Button>
          </div>
          <details className="how">
            <summary>Paste a notice to check (optional)</summary>
            <label className="field section">
              <span>Pasted notice — treated as unverified, never as a source</span>
              <textarea maxLength={limit('notice_cap')} value={notice} onChange={(e) => setNotice(e.target.value)} rows={3} />
            </label>
          </details>
        </form>
      </section>
      {status === 'error' ? <Banner tone="error">The answer could not be fetched. Help still works offline.</Banner> : null}
      {result ? <AiLines result={result} tag={tagFor(result)} onOpen={(source, opener) => setDrawer({ source, opener })} /> : null}
      {drawer ? (
        <Suspense fallback={null}>
          <SourceDrawer
            source={drawer.source}
            onClose={() => {
              const opener = drawer.opener;
              setDrawer(null);
              opener.focus();
            }}
          />
        </Suspense>
      ) : null}
    </>
  );
}
