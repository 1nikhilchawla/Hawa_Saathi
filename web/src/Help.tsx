/**
 * Help screen: emergency and urgent instructions bundled in the app, so they work offline and
 * with AI declined. The number comes from the `india_help` registry slot; the link never dials.
 */
import { useEffect, useRef } from 'react';
import { helpLines, helpNumber, safetyQuestion, type SafetyResult } from './safety';

const DEFAULT_TEMPLATES = ['co', 'severe', 'child_fast'];

/** Help screen; with an active emergency it focuses an assertive alert. */
export default function Help({ alert }: { alert: SafetyResult | null }) {
  const ref = useRef<HTMLDivElement>(null);
  const active = alert !== null && (alert.state === 'emergency' || alert.state === 'urgent');
  useEffect(() => {
    if (active) ref.current?.focus();
  }, [active, alert]);
  const number = helpNumber();
  const lines = helpLines(active && alert ? alert.templateIds : DEFAULT_TEMPLATES);
  return (
    <>
      <h1>Help · मदद</h1>
      {alert?.state === 'clarify' && alert.questionId ? (
        <section className="card clarify" aria-labelledby="clarify-h">
          <h2 id="clarify-h">One safety question first</h2>
          <p>{safetyQuestion(alert.questionId).en}</p>
          <p lang="hi">{safetyQuestion(alert.questionId).hi}</p>
          <p>Answer it on My household. Time, exercise and window advice wait until then.</p>
        </section>
      ) : null}
      <div
        ref={ref}
        tabIndex={-1}
        role={active ? 'alert' : undefined}
        aria-live={active ? 'assertive' : 'polite'}
        className={active ? 'emergency card' : 'card'}
      >
        {active ? <h2>Act now</h2> : <h2>If someone is in danger</h2>}
        {lines.map((line) => (
          <div key={line.templateId} className="help-line">
            <p>
              <span aria-hidden="true">⚠ </span>
              {line.en}
            </p>
            <p lang="hi">{line.hi}</p>
            <p className="provenance">
              sources {line.sourceIds.join(', ')} · {line.reviewStatus}
            </p>
          </div>
        ))}
        <p>
          <a className="call" href={`tel:${number}`}>
            Call {number} · {number} पर फ़ोन करें
          </a>
        </p>
      </div>
    </>
  );
}
