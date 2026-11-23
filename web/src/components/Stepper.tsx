/**
 * Stepper: named steps, "Step n of N" text and a progress bar for the household flow.
 */

/** Progress header for a multi-step form. */
export function Stepper({ steps, current }: { steps: string[]; current: number }) {
  const percent = ((current + 1) / steps.length) * 100;
  return (
    <nav className="stepper" aria-label="Household steps">
      <ol>
        {steps.map((step, index) => (
          <li key={step} aria-current={index === current ? 'step' : undefined}>
            {index + 1} {step}
          </li>
        ))}
      </ol>
      <p className="stepper__count">
        Step {current + 1} of {steps.length}
      </p>
      <div className="progress" aria-hidden="true">
        <span className="progress__bar" style={{ width: `${percent}%` }} />
      </div>
    </nav>
  );
}
