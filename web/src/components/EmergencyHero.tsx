/**
 * EmergencyHero: the full-width danger panel with the active instruction (English, then Hindi)
 * and a white call button that stays red-on-white in every state. When active it is an assertive
 * alert whose heading (the first instruction) receives focus; `focusKey` moves focus back to it.
 */
import { Phone, TriangleAlert } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { useLang, useT } from '../i18n';
import type { HelpLine } from '../safety';

/** The first sentence of an instruction, used as the alert heading. */
function firstSentence(text: string): string {
  const end = text.search(/[.।] /);
  return end === -1 ? text : text.slice(0, end + 1);
}

/**
 * Emergency hero; `active` means a current emergency or urgent result. The chosen language is
 * shown; `showOther` adds the other one (U-4). The Call button always carries both labels.
 */
export function EmergencyHero({
  active,
  lines,
  number,
  focusKey = 0,
  showOther = false,
}: {
  active: boolean;
  lines: HelpLine[];
  number: string;
  focusKey?: number;
  showOther?: boolean;
}) {
  const lang = useLang();
  const tr = useT();
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (active) heading.current?.focus();
  }, [active, lines, focusKey]);
  const first = lines[0];
  return (
    <div
      role={active ? 'alert' : undefined}
      aria-live={active ? 'assertive' : 'polite'}
      className="emergency-hero"
      aria-labelledby="emergency-title"
    >
      <h2 id="emergency-title" ref={heading} tabIndex={-1}>
        <TriangleAlert size={24} aria-hidden="true" />{' '}
        {active && first ? firstSentence(lang === 'hi' ? first.hi : first.en) : tr('If someone is in danger')}
      </h2>
      {active ? (
        <>
          <p className="emergency-hero__paused">{tr('Routine suggestions are paused.')}</p>
          {lines.map((line) => (
            <div key={line.templateId}>
              <p className="emergency-hero__msg">{lang === 'hi' ? line.hi : line.en}</p>
              {showOther ? (
                <p className="emergency-hero__msg" lang={lang === 'hi' ? 'en' : 'hi'}>
                  {lang === 'hi' ? line.en : line.hi}
                </p>
              ) : null}
            </div>
          ))}
        </>
      ) : (
        <p className="emergency-hero__msg">{tr('Call {number} for police, fire or ambulance in India.', { number })}</p>
      )}
      <a className="call" href={`tel:${number}`}>
        <Phone size={22} aria-hidden="true" />
        <span lang="en">Call {number}</span> · <span lang="hi">{number} पर फ़ोन करें</span>
      </a>
    </div>
  );
}
