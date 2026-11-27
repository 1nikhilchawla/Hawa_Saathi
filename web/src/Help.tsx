/**
 * Help: emergency-first. Bundled instructions work offline and with AI declined; the number
 * comes from the `india_help` registry slot and the call link never dials by itself. Leaving
 * safety help needs an explicit "Yes"; "Not sure" (the default) keeps help on screen.
 */
import { Baby, BedSingle, FireExtinguisher, Flame, Fuel, HeartPulse, Info, LogOut, type LucideIcon } from 'lucide-react';
import { useState } from 'react';
import { EmergencyHero } from './components/EmergencyHero';
import { exitQuestion, LeaveSafety } from './components/LeaveSafety';
import { SafetyNet } from './components/SafetyNet';
import { Banner, Button } from './components/ui';
import { EN, useLang, useT } from './i18n';
import { assessSafety, helpLines, helpNumber, safetyQuestion } from './safety';
import { isCombustion, type ScreenProps } from './state';

const SITUATIONS: { id: string; title: string; icon: LucideIcon }[] = [
  { id: 'fire', title: 'Fire or a home filling with smoke', icon: FireExtinguisher },
  { id: 'gas_leak', title: 'Gas leak or smell of gas', icon: Fuel },
  { id: 'co', title: 'Fumes or suspected carbon monoxide', icon: Flame },
  { id: 'unconscious', title: 'Someone has fainted or will not wake', icon: BedSingle },
  { id: 'severe', title: 'Severe symptoms', icon: HeartPulse },
  { id: 'child_fast', title: 'A child breathing fast', icon: Baby },
];

/** Offline-safe names for the help sources (no network needed on this screen). */
const SOURCE_NAMES: Record<string, string> = {
  'co.help': 'NHS carbon monoxide guidance',
  'help.india': 'MHA Emergency Response Support System',
  'child.triage': 'NHM F-IMNCI chart booklet',
  'health.faint': 'NHS fainting guidance',
  'health.india': 'MoHFW / NCDC advisory',
  'fire.dfs': 'Delhi Fire Service',
  'gas.bpcl': 'Bharatgas safety FAQ',
  'lpg.1906': 'LPG Emergency Helpline (PIB)',
};

/** Help screen; with an active emergency the hero is a focused assertive alert. */
export default function Help({ state, dispatch, navigate }: ScreenProps) {
  const alert = state.safety;
  const active = alert !== null && (alert.state === 'emergency' || alert.state === 'urgent');
  const number = helpNumber();
  const activeLines = active && alert ? helpLines(alert.templateIds) : [];
  const [leaving, setLeaving] = useState(false);
  const [focusKey, setFocusKey] = useState(0);
  const [stillNeeded, setStillNeeded] = useState(false);
  const [showOther, setShowOther] = useState(false);
  const lang = useLang();
  const tr = useT();
  /** The chosen language; the other one (marked with its own lang) only when asked for (U-4). */
  const pair = (en: string, hi: string, strong = false) => {
    const first = lang === 'hi' ? hi : en;
    const second = lang === 'hi' ? <p lang="en">{en}</p> : <p lang="hi">{hi}</p>;
    return (
      <>
        <p className="section">{strong ? <strong>{first}</strong> : first}</p>
        {showOther ? second : null}
      </>
    );
  };

  function confirmSafe() {
    const { safety, ventilation } = state.request.profile;
    const flags = isCombustion(safety.burning_now) ? { ...safety, burning_now: 'none' as const } : safety;
    const next = assessSafety(flags, '', ventilation);
    setLeaving(false);
    if (next.state === 'emergency' || next.state === 'urgent') {
      // A symptom answer on Household still needs help: stay here and say why.
      dispatch({ type: 'safety', result: next });
      setStillNeeded(true);
      setFocusKey(focusKey + 1);
      return;
    }
    dispatch({ type: 'leave_safety' });
    navigate(state.ready ? 'today' : 'profile');
  }

  return (
    <>
      <div className="page-head">
        <h1>
          {lang === 'hi' ? (
            <>
              मदद · <span lang="en">Help</span>
            </>
          ) : (
            <>
              Help · <span lang="hi">मदद</span>
            </>
          )}
        </h1>
        <Button small variant="secondary" aria-pressed={showOther} onClick={() => setShowOther(!showOther)}>
          {lang === 'hi' ? <span lang="en">Read in English</span> : <span lang="hi">हिंदी में पढ़ें</span>}
        </Button>
      </div>
      {alert?.state === 'clarify' && alert.questionId ? (
        <section className="card section" aria-labelledby="clarify-h">
          <h2 id="clarify-h">{tr('One safety question first')}</h2>
          {pair(safetyQuestion(alert.questionId).en, safetyQuestion(alert.questionId).hi)}
          <p className="meta">{tr('Answer it on Household. Time, exercise and window advice wait until then.')}</p>
          <SafetyNet getHelp={false} />
        </section>
      ) : null}
      <EmergencyHero active={active} lines={activeLines} number={number} focusKey={focusKey} showOther={showOther} />
      {active && alert ? (
        <div className="section">
          {stillNeeded ? (
            <Banner tone="warn">{tr('A symptom you marked on Household still needs help. Change it there once it has passed.')}</Banner>
          ) : null}
          {leaving ? (
            <LeaveSafety
              question={exitQuestion(alert.templateIds)}
              onYes={confirmSafe}
              onNotSure={() => {
                setLeaving(false);
                setFocusKey(focusKey + 1);
              }}
            />
          ) : (
            <Button variant="secondary" icon={LogOut} onClick={() => setLeaving(true)}>
              {tr('Leave safety help')}
            </Button>
          )}
        </div>
      ) : null}
      <div className="grid-3 section">
        {SITUATIONS.map(({ id, title, icon: Icon }) => {
          const line = helpLines([id])[0];
          if (!line) return null;
          return (
            <section key={id} className="card situation" aria-labelledby={`sit-${id}`}>
              <h3 id={`sit-${id}`}>
                <Icon size={22} aria-hidden="true" />
                {tr(title)}
              </h3>
              {pair(line.en, line.hi, true)}
              <p className="meta">
                {tr('Sources:')} <EN>{line.sourceIds.map((s) => SOURCE_NAMES[s] ?? s).join(', ')}</EN>
              </p>
            </section>
          );
        })}
      </div>
      <div className="banner banner--info section" role="note">
        <Info size={20} aria-hidden="true" />
        <p className="banner__body">
          {tr('Clinical and language review pending. These instructions follow public guidance; no clinician has signed off yet.')}
        </p>
      </div>
    </>
  );
}
