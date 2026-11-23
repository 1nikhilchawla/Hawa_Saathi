/**
 * Help: emergency-first. Bundled instructions work offline and with AI declined; the number
 * comes from the `india_help` registry slot and the call link never dials by itself.
 */
import { Baby, Flame, HeartPulse, Info, type LucideIcon } from 'lucide-react';
import { EmergencyHero } from './components/EmergencyHero';
import { helpLines, helpNumber, safetyQuestion, type SafetyResult } from './safety';

const SITUATIONS: { id: string; title: string; icon: LucideIcon }[] = [
  { id: 'co', title: 'Fumes or suspected carbon monoxide', icon: Flame },
  { id: 'severe', title: 'Severe symptoms', icon: HeartPulse },
  { id: 'child_fast', title: 'A child breathing fast', icon: Baby },
];

/** Offline-safe names for the help sources (no network needed on this screen). */
const SOURCE_NAMES: Record<string, string> = {
  'co.help': 'NHS carbon monoxide guidance',
  'help.india': 'MHA Emergency Response Support System',
  'child.triage': 'NHM F-IMNCI chart booklet',
  'health.india': 'MoHFW / NCDC advisory',
};

/** Help screen; with an active emergency the hero is a focused assertive alert. */
export default function Help({ alert }: { alert: SafetyResult | null }) {
  const active = alert !== null && (alert.state === 'emergency' || alert.state === 'urgent');
  const number = helpNumber();
  const activeLines = active && alert ? helpLines(alert.templateIds) : [];
  return (
    <>
      <div className="page-head">
        <h1>
          Help · <span lang="hi">मदद</span>
        </h1>
      </div>
      {alert?.state === 'clarify' && alert.questionId ? (
        <section className="card section" aria-labelledby="clarify-h">
          <h2 id="clarify-h">One safety question first</h2>
          <p className="section">{safetyQuestion(alert.questionId).en}</p>
          <p lang="hi">{safetyQuestion(alert.questionId).hi}</p>
          <p className="meta">Answer it on Household. Time, exercise and window advice wait until then.</p>
        </section>
      ) : null}
      <EmergencyHero active={active} lines={activeLines} number={number} />
      <div className="grid-3 section">
        {SITUATIONS.map(({ id, title, icon: Icon }) => {
          const line = helpLines([id])[0];
          if (!line) return null;
          return (
            <section key={id} className="card situation" aria-labelledby={`sit-${id}`}>
              <h3 id={`sit-${id}`}>
                <Icon size={22} aria-hidden="true" />
                {title}
              </h3>
              <p className="section">
                <strong>{line.en}</strong>
              </p>
              <p lang="hi">{line.hi}</p>
              <p className="meta">sources: {line.sourceIds.map((s) => SOURCE_NAMES[s] ?? s).join(', ')}</p>
            </section>
          );
        })}
      </div>
      <div className="banner banner--info section" role="note">
        <Info size={20} aria-hidden="true" />
        <p className="banner__body">
          Clinical and language review pending. These instructions follow public guidance; no clinician has signed off yet.
        </p>
      </div>
    </>
  );
}
