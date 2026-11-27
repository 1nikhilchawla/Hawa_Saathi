/**
 * The red-flag line that closes every abstained, clarify or failed answer (SEC-03): the number
 * comes from the `india_help` slot of the constants registry, never typed in, plus a Get help link.
 * When the server already sent the sentence (a rendered line carrying the `help.number` slot),
 * pass `sentence={false}` so it is not shown twice.
 */
import { Tx, useT } from '../i18n';
import { helpNumber } from '../safety';

/** English source text of the safety line (the Hindi is in `hi.ts`, keyed by this text). */
export const SAFETY_NET = 'If anyone has chest pain, severe breathlessness, blue lips or has fainted, call {number} now.';

/** True when a rendered answer already carries the sourced help-number line. */
export function hasHelpLine(rendered: readonly { slot_ids: readonly string[] }[]): boolean {
  return rendered.some((line) => line.slot_ids.includes('help.number'));
}

/** The safety line with a tel: link, and optionally a Get help link. */
export function SafetyNet({ sentence = true, getHelp = true }: { sentence?: boolean; getHelp?: boolean }) {
  const number = helpNumber();
  const tr = useT();
  if (!sentence && !getHelp) return null;
  return (
    <p className="safety-line section">
      {sentence ? <Tx text={SAFETY_NET} parts={{ number: <a href={`tel:${number}`}>{number}</a> }} /> : null}
      {sentence && getHelp ? ' · ' : null}
      {getHelp ? <a href="#/help">{tr('Get help')}</a> : null}
    </p>
  );
}
