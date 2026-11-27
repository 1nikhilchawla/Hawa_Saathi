/**
 * Stepper: named steps, "Step n of N" text and a progress bar for the household flow.
 */

import { useT } from '../i18n';

/** Progress header for a multi-step form. */
export function Stepper({ steps, current }: { steps: string[]; current: number }) {
  const tr = useT();
  const percent = ((current + 1) / steps.length) * 100;
  return (
    <nav className="stepper" aria-label={tr('Household steps')}>
      <ol>
        {steps.map((step, index) => (
          <li key={step} aria-current={index === current ? 'step' : undefined}>
            {index + 1} {tr(step)}
          </li>
        ))}
      </ol>
      <p className="stepper__count">{tr('Step {n} of {total}', { n: String(current + 1), total: String(steps.length) })}</p>
      <div className="progress" aria-hidden="true">
        <span className="progress__bar" style={{ width: `${percent}%` }} />
      </div>
    </nav>
  );
}
