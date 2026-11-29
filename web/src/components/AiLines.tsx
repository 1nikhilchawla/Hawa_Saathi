/** Rendered AI or template lines, shared by Today's "Explain this plan" and Ask. */
import type { AIResult } from '../api';
import { langAttr } from '../copy';
import { useT } from '../i18n';
import { AiBadge } from './AiBadge';
import { SourcePills } from './SourcePill';
import type { SourceOpener } from './ui';

/** Rendered AI or template lines with their mode tag and source pills. */
export function AiLines({ result, onOpen }: { result: AIResult; onOpen?: SourceOpener }) {
  const tr = useT();
  return (
    <div className={`card section ${result.mode === 'abstained' ? 'answer--abstain' : ''}`} aria-live="polite">
      <p>
        <AiBadge result={result} />
      </p>
      <div className="section stack-sm">
        {result.rendered.map((line, index) => (
          <p key={index} lang={langAttr(line.lang)}>
            {line.text}
          </p>
        ))}
      </div>
      {result.citations.length > 0 ? (
        <div className="section">
          <p className="meta">{tr('Sources')}</p>
          {onOpen ? <SourcePills ids={result.citations} onOpen={onOpen} /> : <p className="meta">sources {result.citations.join(', ')}</p>}
        </div>
      ) : null}
    </div>
  );
}
