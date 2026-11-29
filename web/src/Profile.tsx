/**
 * Household: a blank 4-step setup (Where → Safety → Your day → Events) in one route. Nothing is
 * pre-selected; planning waits for explicit answers to the place and both safety questions. A
 * combustion or red-flag answer jumps straight to Help, and moving an answer away from a hazard
 * asks for explicit confirmation first. The example household is shown read-only with
 * "Enter my details", which clears every example value.
 */
import { useEffect, useRef, useState } from 'react';
import { ApiError, fetchAI, type AIResult, type Profile as ProfileData, type SafetyFlagsBody } from './api';
import { Stepper } from './components/Stepper';
import { Banner, Button, StateChip } from './components/ui';
import { t } from './copy';
import { useT } from './i18n';
import { localityLabel } from './localities';
import { assessSafety, routeFor, type SafetyResult } from './safety';
import {
  BUDGET,
  BURNING,
  DescribeCard,
  EventsStep,
  FUEL,
  HomeCard,
  ROOMS,
  SafetyStep,
  StepActions,
  WhereStep,
  type Describe,
  type Pending,
  type Update,
} from './SetupSteps';
import { allAnswered, blankDay, isActive, type Answered, type DayDraft, type ScreenProps } from './state';
import { parseTimes, type TimeSuggestion } from './timeparse';

const STEPS = ['Where is your household?', 'Safety right now', 'Your day', 'Events'];

/** The Events step as editable text, rebuilt from the request so it survives navigation. */
function draftFrom(state: ScreenProps['state']): DayDraft {
  const { inputs, profile } = state.request;
  const window = (id: string) => inputs.event_windows.find((w) => w.event === id);
  const errand = window('errand');
  const pickup = window('pickup');
  const span = inputs.allowed_span;
  return {
    errand: {
      start: errand?.start ?? '',
      duration: errand ? String(errand.duration_min) : '',
      from: span?.start ?? '',
      to: span?.end ?? '',
      strenuous: profile.flexible.some((e) => e.id === 'errand' && e.activity === 'strenuous'),
      mode: profile.flexible.find((e) => e.id === 'errand')?.mode ?? '',
    },
    pickup: { start: pickup?.start ?? '', duration: pickup ? String(pickup.duration_min) : '' },
  };
}

const active = (result: SafetyResult) => result.state === 'emergency' || result.state === 'urgent';

/** The household screen. */
export default function Profile(props: ScreenProps) {
  return props.state.household === 'example' ? <ExampleSummary {...props} /> : <Setup {...props} />;
}

/** The calm banner shown wherever the example household is in use. */
export function ExampleBanner({ onEnter }: { onEnter: () => void }) {
  const tr = useT();
  return (
    <Banner
      tone="info"
      action={
        <Button small variant="secondary" onClick={onEnter}>
          {tr('Enter my details')}
        </Button>
      }
    >
      {tr('Example household — replace with yours. Its values are labelled “Example”.')}
    </Banner>
  );
}

/** Read-only example household with the way out to a blank setup. */
function ExampleSummary({ state, dispatch, navigate }: ScreenProps) {
  const tr = useT();
  const { profile, inputs } = state.request;
  const lang = profile.language;
  const errand = inputs.event_windows.find((w) => w.event === 'errand');
  const pickup = inputs.event_windows.find((w) => w.event === 'pickup');
  const rows: [string, string][] = [
    ['Place', localityLabel(profile.locality, lang) ?? profile.locality],
    ['Burning indoors now', BURNING.find((b) => b.value === profile.safety.burning_now)?.label ?? ''],
    ['Cooking fuel', FUEL.find((f) => f.value === profile.current_fuel)?.label ?? ''],
    ['Rooms', ROOMS.find((r) => r.value === profile.room)?.label ?? ''],
    ['Budget for changes', BUDGET.find((b) => b.value === profile.budget)?.label ?? ''],
    [
      'Errand',
      errand
        ? tr('{start}, can move {from}–{to}', {
            start: errand.start,
            from: inputs.allowed_span?.start ?? '',
            to: inputs.allowed_span?.end ?? '',
          })
        : 'none',
    ],
    ['School pickup (fixed)', pickup?.start ?? 'none'],
  ];
  return (
    <>
      <div className="page-head">
        <h1>{t('navProfile', lang)}</h1>
      </div>
      <ExampleBanner onEnter={() => dispatch({ type: 'enter_details' })} />
      <section className="card section" aria-labelledby="example-h">
        <h2 id="example-h">{t('exampleHousehold', lang)}</h2>
        <dl className="summary section">
          {rows.map(([label, value]) => (
            <div key={label}>
              <dt>{tr(label)}</dt>
              <dd>
                {tr(value)} <StateChip state="simulated" />
              </dd>
            </div>
          ))}
        </dl>
        <div className="actions">
          <Button variant="primary" onClick={() => navigate('today')}>
            {tr('See the example plan')}
          </Button>
        </div>
      </section>
    </>
  );
}

/**
 * "Describe your day": the typed text, its safety check (a hazard goes to Help with no AI call),
 * the clock times found deterministically and the AI's reading, applied only when confirmed.
 */
function useDescribe({ state, dispatch, navigate }: ScreenProps, update: Update): Describe {
  const profile = state.request.profile;
  const [text, setText] = useState('');
  const [result, setResult] = useState<AIResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [suggestions, setSuggestions] = useState<TimeSuggestion[]>([]);

  async function interpret() {
    const textGate = assessSafety(profile.safety, text, profile.ventilation);
    dispatch({ type: 'safety', result: textGate });
    if (routeFor(textGate) === 'help') {
      navigate('help');
      return;
    }
    // Clock times are found here, deterministically, and only offered on the next step.
    setSuggestions(parseTimes(text));
    setBusy(true);
    setError(null);
    try {
      setResult(
        await fetchAI('profile', {
          text,
          language: profile.language,
          consent: state.consent,
          safety: profile.safety,
          ventilation: profile.ventilation,
          confirmed_fixed: profile.fixed.map((e) => e.kind),
          revision: profile.revision,
        }),
      );
    } catch (exc) {
      setError(exc instanceof ApiError ? exc.messageId : 'error.offline');
    } finally {
      setBusy(false);
    }
  }

  function confirmProposal() {
    const proposal = result?.proposal;
    if (!proposal) return;
    const changes: Partial<ProfileData> = {};
    if (proposal.fuel !== 'unknown') changes.current_fuel = proposal.fuel as ProfileData['current_fuel'];
    if (proposal.room !== 'unknown') changes.room = proposal.room as ProfileData['room'];
    if (proposal.budget !== 'unknown') changes.budget = proposal.budget as ProfileData['budget'];
    update(changes);
    setResult(null);
  }

  return { text, setText, result, dismiss: () => setResult(null), busy, error, suggestions, interpret, confirmProposal };
}

/** The blank 4-step setup for the family's own household. */
function Setup(props: ScreenProps) {
  const { state, dispatch, navigate } = props;
  const tr = useT();
  const profile = state.request.profile;
  const lang = profile.language;
  const answered = state.answered;
  const [step, setStep] = useState(0);
  const describe = useDescribe(props, update);
  const [day, setDay] = useState<DayDraft>(() => (state.household === 'none' ? blankDay() : draftFrom(state)));
  const [pending, setPending] = useState<Pending | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const moved = useRef(false);
  const gate = assessSafety(profile.safety, '', profile.ventilation);
  const nothingBurning = answered.burning && profile.safety.burning_now === 'none';
  const safetyAnswered = answered.burning && (nothingBurning || answered.ventilation);
  const safetyOk = safetyAnswered && gate.state === 'clear';

  useEffect(() => {
    if (moved.current) heading.current?.focus();
  }, [step]);

  function go(next: number) {
    moved.current = true;
    setStep(next);
  }

  function apply(changes: Partial<ProfileData>, keys: (keyof Answered)[]) {
    const next = { ...profile, ...changes };
    const result = assessSafety(next.safety, '', next.ventilation);
    dispatch({ type: 'profile', changes, answered: keys });
    dispatch({ type: 'safety', result });
    // Jump to Help when a change introduces a hazard; an already-active one stays visible on
    // Help and in the Get help button while the family reaches the answer to change it.
    if (active(result) && !active(gate)) navigate('help');
  }

  function update(changes: Partial<ProfileData>, keys: (keyof Answered)[] = []) {
    const next = { ...profile, ...changes };
    const result = assessSafety(next.safety, '', next.ventilation);
    // Moving away from a hazard never unlocks planning silently: ask first.
    if (answered.burning && active(gate) && !active(result)) {
      setPending({ changes, keys, from: gate });
      return;
    }
    apply(changes, keys);
  }

  function flag<K extends keyof SafetyFlagsBody>(key: K, value: SafetyFlagsBody[K], keys: (keyof Answered)[] = []) {
    update({ safety: { ...profile.safety, [key]: value } }, keys);
  }

  function leave(held: Pending) {
    apply(held.changes, held.keys);
    // The same explicit "Yes" as Leave safety help: the only way an alert ends.
    dispatch({ type: 'leave_safety' });
    setPending(null);
  }

  function editDay(next: DayDraft) {
    setDay(next);
    dispatch({ type: 'day', day: next });
  }

  const canContinue = step === 0 ? answered.locality : step === 1 ? safetyOk : true;
  return (
    <>
      <div className="page-head">
        <h1>{t('navProfile', lang)}</h1>
        <p>{tr('Four short steps. Nothing is chosen for you; nothing you type is stored after you leave.')}</p>
      </div>
      <Stepper steps={STEPS} current={step} />
      {isActive(state.safety) ? (
        <Banner
          tone="warn"
          action={
            <Button small variant="danger" onClick={() => navigate('help')}>
              {t('getHelp', lang)}
            </Button>
          }
        >
          {tr('Safety help is active. Planning stays paused until you leave safety help and confirm everyone is safe.')}
        </Banner>
      ) : null}
      <section className="card" aria-labelledby="step-h">
        <h2 id="step-h" ref={heading} tabIndex={-1}>
          {tr(STEPS[step] ?? '')}
        </h2>
        <div className="section">
          {step === 0 ? <WhereStep profile={profile} answered={answered} update={update} dispatch={dispatch} /> : null}
          {step === 1 ? (
            <SafetyStep
              profile={profile}
              answered={answered}
              pending={pending}
              onLeave={leave}
              onNotSure={() => {
                setPending(null);
                navigate('help');
              }}
              flag={flag}
              update={update}
              nothingBurning={nothingBurning}
              safetyAnswered={safetyAnswered}
              safetyOk={safetyOk}
            />
          ) : null}
          {step === 2 ? (
            <div className="stack">
              <DescribeCard lang={lang} consent={state.consent} dispatch={dispatch} describe={describe} />
              <HomeCard profile={profile} update={update} />
            </div>
          ) : null}
          {step === 3 ? (
            <EventsStep
              day={day}
              editDay={editDay}
              suggestions={describe.suggestions}
              result={describe.result}
              onConfirm={describe.confirmProposal}
              onBack={() => go(step - 1)}
            />
          ) : null}
        </div>
        <StepActions
          first={step === 0}
          last={step === STEPS.length - 1}
          canContinue={canContinue}
          canBuild={allAnswered(answered, profile.safety.burning_now) && safetyOk}
          onBack={() => go(step - 1)}
          onNext={() => go(step + 1)}
          onBuild={() => {
            dispatch({ type: 'ready' });
            navigate('today');
          }}
        />
      </section>
    </>
  );
}
