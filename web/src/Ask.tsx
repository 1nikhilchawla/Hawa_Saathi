/**
 * Ask: chat-style grounded answers from the vetted corpus, a vetted fixed answer, or an honest
 * abstention. A pasted notice is sent only as untrusted text and never becomes a source. The
 * question and the notice are both screened for hazards first; a hazard goes straight to Help
 * with no provider call. Works before any household is set up (text-only screening).
 */
import { CalendarClock, MessageCircleQuestion, Send } from 'lucide-react';
import { Suspense, lazy, useState } from 'react';
import { ApiError, fetchAI, type AIResult, type Source } from './api';
import { SafetyNet, hasHelpLine } from './components/SafetyNet';
import { Banner, Button, StateChip } from './components/ui';
import { limit, t } from './copy';
import { useT } from './i18n';
import { assessSafety, routeFor } from './safety';
import type { ScreenProps } from './state';
import { aiStatusText, useStatus } from './status';
import { AiLines } from './components/AiLines';

const SourceDrawer = lazy(() => import('./components/SourceDrawer'));
/** Questions answered from reviewed passages. */
/** Suggested questions; on Hindi screens the Hindi question is shown and sent (U-5). */
const SUGGESTIONS: { text: string; lang: 'en' | 'hi-Latn'; hi: string }[] = [
  { text: 'Do plants clean smoke?', lang: 'en', hi: 'क्या पौधे धुआँ साफ़ करते हैं?' },
  { text: 'Paudhe se dhuaan saaf hota hai kya?', lang: 'hi-Latn', hi: 'क्या पौधों से धुआँ साफ़ होता है?' },
  { text: 'What size of air cleaner does my room need?', lang: 'en', hi: 'मेरे कमरे के लिए कितना बड़ा एयर क्लीनर चाहिए?' },
  { text: 'Is LPG cleaner than a chulha for cooking?', lang: 'en', hi: 'क्या खाना पकाने के लिए LPG, चूल्हे से साफ़ है?' },
  { text: 'What does GRAP Stage III mean for my family?', lang: 'en', hi: 'GRAP चरण III का मेरे परिवार के लिए क्या मतलब है?' },
];
/** What Ask can help with (U-5), shown before the first answer. */
const CAN_HELP = [
  'When to do an errand so you breathe less smoke',
  'Indoor air: free steps and the purifier size for your room',
  'Cleaner alternatives: shared rides and LPG cooking',
  'Pollution orders: which GRAP order applied on a date',
];

/** The Ask screen. */
export default function Ask({ state, dispatch, navigate }: ScreenProps) {
  const lang = state.request.profile.language;
  const [question, setQuestion] = useState('');
  const [notice, setNotice] = useState('');
  const [result, setResult] = useState<AIResult | null>(null);
  const [status, setStatus] = useState<'idle' | 'loading' | 'error'>('idle');
  const [drawer, setDrawer] = useState<{ source: Source; opener: HTMLButtonElement; evidence?: string | undefined } | null>(null);

  const aiStatus = useStatus();
  const tr = useT();
  const { answered, request } = state;
  const flags = answered.burning ? request.profile.safety : null;
  const ventilation = answered.ventilation ? request.profile.ventilation : 'unknown';

  async function ask(text: string) {
    for (const screened of [text, notice]) {
      const gate = assessSafety(flags, screened, ventilation);
      if (routeFor(gate) === 'help') {
        dispatch({ type: 'safety', result: gate });
        navigate('help');
        return;
      }
    }
    setStatus('loading');
    try {
      setResult(
        await fetchAI('ask', {
          question: text,
          pasted_notice: notice.trim() === '' ? null : notice,
          language: lang,
          locality: answered.locality ? request.profile.locality : 'other',
          as_of: request.context.as_of,
          consent: state.consent,
          safety: flags,
          ventilation,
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
        <p>{tr('Answers come only from reviewed sources. If they do not cover your question, we say so.')}</p>
        <p>
          <StateChip
            state={
              aiStatus?.providerEnabled
                ? aiStatus.lastProvider && aiStatus.lastProvider.outcome !== 'ok'
                  ? 'unknown'
                  : 'simulated'
                : 'estimated'
            }
            label={tr(aiStatusText(aiStatus))}
          />
        </p>
      </div>
      <section className="card ask-composer" aria-labelledby="ask-h">
        <h2 id="ask-h">
          <MessageCircleQuestion size={22} aria-hidden="true" /> {tr('Ask about smoke and smog')}
        </h2>
        <div className="pills section" role="group" aria-label={tr('Suggested questions')}>
          {SUGGESTIONS.map((example) => {
            const text = lang === 'hi' ? example.hi : example.text;
            return (
              <button
                key={example.text}
                type="button"
                className="pill"
                lang={lang === 'hi' ? 'hi' : example.lang}
                onClick={() => {
                  setQuestion(text);
                  void ask(text);
                }}
              >
                {text}
              </button>
            );
          })}
          <button type="button" className="pill" onClick={() => navigate('today')}>
            <CalendarClock size={14} aria-hidden="true" />
            {tr('Compare errand times (Today)')}
          </button>
          <button type="button" className="pill" onClick={() => navigate('today')}>
            <CalendarClock size={14} aria-hidden="true" />
            {tr('Shared ride saving (Today)')}
          </button>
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
              <span>{tr('Your question')}</span>
              <input maxLength={limit('text_cap')} value={question} onChange={(e) => setQuestion(e.target.value)} required />
            </label>
            <Button variant="primary" type="submit" icon={Send} loading={status === 'loading'}>
              {status === 'loading' ? t('loading', lang) : tr('Ask')}
            </Button>
          </div>
          <details className="how">
            <summary>{tr('Paste a notice to check (optional)')}</summary>
            <label className="field section">
              <span>{tr('Pasted notice — treated as unverified, never as a source')}</span>
              <textarea maxLength={limit('notice_cap')} value={notice} onChange={(e) => setNotice(e.target.value)} rows={3} />
            </label>
          </details>
        </form>
      </section>
      {result === null && status !== 'error' ? (
        <section className="card card--flat section" aria-labelledby="can-help-h">
          <h2 id="can-help-h">{tr('What I can help with')}</h2>
          <ul className="stack-sm section">
            {CAN_HELP.map((item) => (
              <li key={item}>{tr(item)}</li>
            ))}
          </ul>
        </section>
      ) : null}
      {status === 'error' ? (
        <>
          <Banner tone="error">{tr('The answer could not be fetched. Help still works offline.')}</Banner>
          <SafetyNet />
        </>
      ) : null}
      {result ? <AiLines result={result} onOpen={(source, opener, evidence) => setDrawer({ source, opener, evidence })} /> : null}
      {result?.mode === 'abstained' ? <SafetyNet sentence={!hasHelpLine(result.rendered)} /> : null}
      {drawer ? (
        <Suspense fallback={null}>
          <SourceDrawer
            source={drawer.source}
            evidence={drawer.evidence}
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
