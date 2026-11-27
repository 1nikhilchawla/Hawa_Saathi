/**
 * LeaveSafety: the explicit exit from safety help. "Not sure" is selected by default and keeps
 * help on screen; only an explicit "Yes" lets planning resume. Used on Help and whenever a
 * Household answer moves away from a hazard, so planning can never unlock silently.
 */
import { useId, useState } from 'react';
import { useT } from '../i18n';
import { Button } from './ui';

/** The confirmation question for a safety result's templates. */
export function exitQuestion(templateIds: readonly string[]): string {
  if (templateIds.includes('gas_leak')) return 'Is the gas shut off and is everyone safe outside?';
  if (templateIds.includes('fire') || templateIds.includes('co')) return 'Is the fire out and is everyone safe outside?';
  return 'Is everyone safe now, and has help been called for anyone who still has these symptoms?';
}

/** The confirmation panel; the caller decides what "Yes" and "Not sure" do. */
export function LeaveSafety({ question, onYes, onNotSure }: { question: string; onYes: () => void; onNotSure: () => void }) {
  const tr = useT();
  const id = useId();
  const [answer, setAnswer] = useState<'not_sure' | 'yes'>('not_sure');
  return (
    <form
      className="card leave-safety section"
      aria-labelledby={`${id}-q`}
      onSubmit={(e) => {
        e.preventDefault();
        if (answer === 'yes') onYes();
        else onNotSure();
      }}
    >
      <fieldset>
        <legend id={`${id}-q`}>{tr(question)}</legend>
        <label className="check">
          <input type="radio" name={`${id}-exit`} value="not_sure" checked={answer === 'not_sure'} onChange={() => setAnswer('not_sure')} />
          {tr('Not sure — keep safety help on screen')}
        </label>
        <label className="check">
          <input type="radio" name={`${id}-exit`} value="yes" checked={answer === 'yes'} onChange={() => setAnswer('yes')} />
          {tr('Yes')}
        </label>
      </fieldset>
      <div className="actions">
        <Button variant="primary" type="submit">
          {tr('Confirm')}
        </Button>
      </div>
    </form>
  );
}
