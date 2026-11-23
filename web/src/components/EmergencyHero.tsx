/**
 * EmergencyHero: the full-width danger panel with the active instruction (English, then Hindi)
 * and a white call button. When active it is an assertive alert that receives focus.
 */
import { Phone, TriangleAlert } from 'lucide-react';
import { useEffect, useRef } from 'react';
import type { HelpLine } from '../safety';

/** Emergency hero; `active` means a current emergency or urgent result. */
export function EmergencyHero({ active, lines, number }: { active: boolean; lines: HelpLine[]; number: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (active) ref.current?.focus();
  }, [active, lines]);
  return (
    <div
      ref={ref}
      tabIndex={-1}
      role={active ? 'alert' : undefined}
      aria-live={active ? 'assertive' : 'polite'}
      className="emergency-hero"
      aria-labelledby="emergency-title"
    >
      <h2 id="emergency-title">
        <TriangleAlert size={24} aria-hidden="true" /> {active ? 'Act now' : 'If someone is in danger'}
      </h2>
      {active ? (
        lines.map((line) => (
          <div key={line.templateId}>
            <p className="emergency-hero__msg">{line.en}</p>
            <p className="emergency-hero__msg" lang="hi">
              {line.hi}
            </p>
          </div>
        ))
      ) : (
        <p className="emergency-hero__msg">Call {number} for police, fire or ambulance in India.</p>
      )}
      <a className="call" href={`tel:${number}`}>
        <Phone size={22} aria-hidden="true" />
        Call {number} · <span lang="hi">{number} पर फ़ोन करें</span>
      </a>
    </div>
  );
}
