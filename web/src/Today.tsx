/**
 * Today: with no household yet, the onboarding call-to-action. Otherwise a greeting, the station
 * hero (latest available reading with an honest status line), the plan hero with both receipts,
 * the regional model card (never a station reading), the 24-hour chart, the legal order and more
 * ways to cut smoke. Every number is a server slot or series value.
 */
import { CalendarClock, Car, CookingPot, Globe, House, Leaf, Lock, RadioTower, RotateCcw, Shield, UserRound } from 'lucide-react';
import { Suspense, lazy, useEffect, useState } from 'react';
import {
  ApiError,
  fetchAI,
  fetchConditions,
  fetchPlan,
  fetchReplay,
  type AIResult,
  type Conditions,
  type Plan,
  type Receipt,
  type Slot,
  type Source,
} from './api';
import DayChart from './components/DayChart';
import { RangeBar } from './components/RangeBar';
import { SourcePill, SourcePills } from './components/SourcePill';
import { Banner, Button, Card, Skeleton, StateChip, Toast, Toggle, ReceiptTile, SlotValue, type SourceOpener } from './components/ui';
import { TAILORED_ACTIONS, actionText, boundaryText, formulaText, langAttr, orderText, rankReasonText, reasonText, t } from './copy';
import { EN, Tx, useT } from './i18n';
import { AiBadge } from './components/AiBadge';
import { localityLabel } from './localities';
import { ExampleBanner } from './Profile';
import type { PinnableAction, ScreenProps } from './state';

const SourceDrawer = lazy(() => import('./components/SourceDrawer'));
type Opener = SourceOpener;

function receiptOf(plan: Plan, metric: string): Receipt | undefined {
  return plan.receipts.find((r) => r.metric === metric);
}

function slotOf(plan: Plan, id: string): Slot | undefined {
  return plan.slots.find((s) => s.id === id);
}

/** "How we calculated this": formula, exact evidence label, source IDs, period and limitation. */
function HowCalc({ receipt }: { receipt: Receipt }) {
  const tr = useT();
  return (
    <details className="how">
      <summary>{tr('How we calculated this')}</summary>
      <dl>
        <dt>{tr('Method')}</dt>
        <dd>{tr(formulaText(receipt.metric))}</dd>
        <dt>{tr('Exact label')}</dt>
        <dd lang="en">{receipt.evidence_kind}</dd>
        <dt>{tr('Source ID')}</dt>
        <dd>
          <code>{receipt.source_ids.join(', ')}</code>
        </dd>
        {receipt.period ? (
          <>
            <dt>{tr('Period')}</dt>
            <dd>{receipt.period}</dd>
          </>
        ) : null}
        <dt>{tr('Limits')}</dt>
        <dd>{tr(boundaryText(receipt.boundary))}</dd>
      </dl>
    </details>
  );
}

/** The tertiary "I can't change this" control, or the kept-as-is chip once used. */
function CantChange({ action, pinned, onPin }: { action: PinnableAction; pinned: boolean; onPin: (a: PinnableAction) => void }) {
  const tr = useT();
  if (pinned) {
    return (
      <span className="kept">
        <StateChip state="blocked" label="Kept as is — saving removed" />
      </span>
    );
  }
  return (
    <Button variant="tertiary" icon={Lock} onClick={() => onPin(action)}>
      {tr("I can't change this")}
    </Button>
  );
}

function FreeTip({ plan }: { plan: Plan }) {
  const tr = useT();
  if (!plan.free_action_id) return null;
  return (
    <div className="free-tip">
      <Leaf size={22} aria-hidden="true" />
      <p>
        <span className="badge-free">{tr('Free')}</span>
        {tr(actionText(plan.free_action_id))}
      </p>
    </div>
  );
}

/** No household yet: the onboarding call-to-action instead of any plan. */
function Onboarding({ dispatch, navigate, lang }: Pick<ScreenProps, 'dispatch' | 'navigate'> & { lang: 'en' | 'hi' | 'pa' }) {
  const tr = useT();
  return (
    <>
      <div className="page-head">
        <h1>{t('navToday', lang)}</h1>
        <p>{tr('Tell us where you live and what your day looks like, and Today shows when the air is lower for your errand.')}</p>
      </div>
      <section className="card onboard" aria-labelledby="onboard-h">
        <h2 id="onboard-h">{tr('Set up your household first')}</h2>
        <p className="section">{tr('Four short steps. Safety comes before any plan, and nothing is chosen for you.')}</p>
        <div className="actions">
          <Button variant="primary" icon={House} onClick={() => navigate('profile')}>
            {tr('Set up my household')}
          </Button>
          <Button variant="tertiary" onClick={() => dispatch({ type: 'example' })}>
            {t('tryExample', lang)}
          </Button>
        </div>
        <p className="meta section">{tr('Your details stay in this tab.')}</p>
      </section>
    </>
  );
}

/** The Today screen. */
export default function Today(props: ScreenProps) {
  const { state, dispatch, navigate } = props;
  if (!state.ready) return <Onboarding dispatch={dispatch} navigate={navigate} lang={state.request.profile.language} />;
  return <Planned {...props} />;
}

function Planned({ state, dispatch, navigate }: ScreenProps) {
  const tr = useT();
  const lang = state.request.profile.language;
  const [failure, setFailure] = useState<{ generation: number; kind: 'offline' | 'error' } | null>(null);
  const [fallback, setFallback] = useState<Plan | null>(null);
  const [conditions, setConditions] = useState<Conditions | null>(null);
  const [retry, setRetry] = useState(0);
  const [after, setAfter] = useState('');
  const [room, setRoom] = useState(() => {
    const dims = state.request.inputs.room;
    return dims ? { length_m: dims.length_m, width_m: dims.width_m, height_m: dims.height_m } : { length_m: '', width_m: '', height_m: '' };
  });
  const [why, setWhy] = useState<'idle' | 'loading'>('idle');
  const [drawer, setDrawer] = useState<{ source: Source; opener: HTMLButtonElement; evidence?: string | undefined } | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const blocked = state.safety !== null && state.safety.state !== 'clear';

  useEffect(() => {
    if (state.plan !== null || blocked) return undefined;
    const controller = new AbortController();
    const generation = state.generation;
    fetchPlan(state.request, controller.signal)
      .then((plan) => {
        dispatch({ type: 'plan', plan, generation });
        setFallback(null);
      })
      .catch(async (exc: unknown) => {
        if (controller.signal.aborted) return;
        if (exc instanceof ApiError) {
          setFailure({ generation, kind: 'error' });
          return;
        }
        setFailure({ generation, kind: 'offline' });
        // The cached example plan is only a fallback for the example household, never for a family's own.
        if (state.household !== 'example') return;
        try {
          setFallback(await fetchReplay());
        } catch {
          setFallback(null);
        }
      });
    return () => controller.abort();
  }, [state.request, state.plan, state.generation, state.household, blocked, dispatch, retry]);

  useEffect(() => {
    const { locality, mode, as_of } = state.request.context;
    const controller = new AbortController();
    fetchConditions(locality, mode, as_of, controller.signal)
      .then(setConditions)
      .catch(() => setConditions(null));
    return () => controller.abort();
  }, [state.request.context]);

  if (blocked) {
    return (
      <>
        <div className="page-head">
          <h1>{t('navToday', lang)}</h1>
        </div>
        <Banner
          tone="warn"
          action={
            <Button variant="danger" onClick={() => navigate('help')}>
              {t('getHelp', lang)}
            </Button>
          }
        >
          {tr('Planning is paused for safety.')}
        </Banner>
      </>
    );
  }

  const plan = state.plan ?? fallback;
  const failed = failure?.generation === state.generation ? failure.kind : null;
  const loading = state.plan === null && failed === null;
  const pin = (action: PinnableAction) => dispatch({ type: 'pin', action });
  const open: Opener = (source, opener, evidence) => setDrawer({ source, opener, evidence });
  const recordedOn = plan ? slotOf(plan, 'replay.date')?.display : undefined;
  const place = localityLabel(state.request.profile.locality, lang) ?? '';

  async function explain() {
    if (!state.plan) return;
    setWhy('loading');
    try {
      const result = await fetchAI('explain', { plan_request: state.request, focus: 'time', consent: state.consent });
      dispatch({ type: 'explain', result });
    } catch {
      dispatch({ type: 'explain', result: null });
    } finally {
      setWhy('idle');
    }
  }

  return (
    <>
      <div className="page-head">
        <h1>{conditions ? t(`greeting_${conditions.greeting}`, lang) : t('navToday', lang)}</h1>
        <p>{tr("Your household's air and routine in {place}", { place })}</p>
        {/* PERF-01: the context line keeps its place while the plan loads, so nothing below moves. */}
        {plan ? (
          <PlanContext plan={plan} />
        ) : (
          <p className="meta" aria-hidden="true">
            {' '}
          </p>
        )}
      </div>
      {state.household === 'example' ? (
        <ExampleBanner
          onEnter={() => {
            dispatch({ type: 'enter_details' });
            navigate('profile');
          }}
        />
      ) : null}
      {failed === 'offline' ? (
        <Banner tone="offline">{t('offline', lang)} Your changes will be recalculated when you are back online.</Banner>
      ) : null}
      {failed === 'error' ? (
        <Banner
          tone="error"
          action={
            <Button small variant="secondary" icon={RotateCcw} onClick={() => setRetry(retry + 1)}>
              {tr('Try again')}
            </Button>
          }
        >
          {tr('The plan could not be built. Check your inputs on Household.')}
        </Banner>
      ) : null}
      {/* U-1: the answer leads. PERF-01: while the plan loads, only the skeletons hold its place
          (the station card above them used to grow when its reading arrived and push them down);
          the station reading shows here only when no plan could be built. */}
      {plan === null && !loading ? <StationHero conditions={conditions} place={place} onOpen={open} /> : null}
      {loading && plan === null ? (
        <div aria-busy="true">
          <p className="visually-hidden" role="status">
            {t('loading', lang)}
          </p>
          <Skeleton kind="hero" />
          <Skeleton kind="chart" />
        </div>
      ) : null}
      {plan === null ? null : (
        <div aria-busy={loading}>
          <section className="hero section" aria-labelledby="hero-eyebrow">
            <p className="eyebrow" id="hero-eyebrow">
              {tr('Your best move today')}
            </p>
            <Headline plan={plan} />
            <MissingHours plan={plan} />
            <div className="grid-2">
              {receiptOf(plan, 'outdoor_contact') ? (
                <ReceiptTile
                  title={t('airBreathe', lang)}
                  receipt={receiptOf(plan, 'outdoor_contact')!}
                  sub={<BaselineLine receipt={receiptOf(plan, 'outdoor_contact')!} />}
                  onOpen={open}
                  recordedOn={recordedOn}
                >
                  <HowCalc receipt={receiptOf(plan, 'outdoor_contact')!} />
                </ReceiptTile>
              ) : null}
              {receiptOf(plan, 'errand_direct_pm25') ? (
                <ReceiptTile title={t('pollutionRelease', lang)} receipt={receiptOf(plan, 'errand_direct_pm25')!} onOpen={open}>
                  <HowCalc receipt={receiptOf(plan, 'errand_direct_pm25')!} />
                </ReceiptTile>
              ) : null}
            </div>
            <div className="actions">
              {plan.ranking?.state === 'ranked' && slotOf(plan, 'window.best') ? (
                <Button
                  variant="primary"
                  icon={CalendarClock}
                  onClick={() => setToast(tr('Planned for {time}', { time: slotOf(plan, 'window.best')?.display ?? '' }))}
                >
                  {tr('Use this time')}
                </Button>
              ) : null}
              <form
                className="inline-fields"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (after !== '') dispatch({ type: 'constraint', after });
                }}
              >
                <label className="field">
                  <span>{tr('Only after')}</span>
                  <input type="time" step={900} value={after} onChange={(e) => setAfter(e.target.value)} />
                </label>
                <Button variant="secondary" type="submit" disabled={after === ''}>
                  {tr('Apply')}
                </Button>
                <Button variant="tertiary" onClick={() => dispatch({ type: 'constraint', after: null })}>
                  {tr('Clear')}
                </Button>
              </form>
              <CantChange action="errand" pinned={state.pinned.includes('errand')} onPin={pin} />
            </div>
            <Toast message={toast} />
            {state.pinned.includes('errand') ? <FreeTip plan={plan} /> : null}
            <div className="actions">
              <Button variant="tertiary" onClick={explain} loading={why === 'loading'} disabled={state.plan === null}>
                {why === 'loading' ? t('loading', lang) : tr('Explain this plan')}
              </Button>
            </div>
            {state.explain ? <AiLines result={state.explain} onOpen={open} /> : null}
          </section>

          <StationHero conditions={conditions} place={place} onOpen={open} />
          {plan.ranking?.reason_id.startsWith('latest_') ? <StaleBanner conditions={conditions} reason={plan.ranking.reason_id} /> : null}
          {conditions ? <RegionalCard conditions={conditions} onOpen={open} /> : null}

          {plan.series.length > 0 && plan.markers ? (
            <Card
              id="chart-h"
              className="section"
              title={
                <Tx
                  text="Outdoor particles by hour at {station} on {date} (recorded station readings)"
                  parts={{
                    station: <EN>{plan.matched_station?.name.split(',')[0] ?? ''}</EN>,
                    date: <EN>{slotOf(plan, 'replay.date')?.display ?? plan.context.as_of}</EN>,
                  }}
                />
              }
            >
              <DayChart
                series={plan.series}
                markers={plan.markers}
                dateLabel={slotOf(plan, 'replay.date')?.display ?? plan.context.as_of}
              />
            </Card>
          ) : null}

          <OrderStrip plan={plan} onOpen={open} />

          <TailoredCard plan={plan} />

          <section className="section" aria-labelledby="more-h">
            <h2 id="more-h">{tr('More ways to cut smoke')}</h2>
            <div className="grid-3">
              <Card id="commute-h" level={3} icon={Car} title={tr('Commute: share the ride that is already going')}>
                {state.pinned.includes('commute') ? (
                  <FreeTip plan={plan} />
                ) : receiptOf(plan, 'trip_direct_pm25') ? (
                  <ReceiptTile
                    title={t('pollutionRelease', lang)}
                    receipt={receiptOf(plan, 'trip_direct_pm25')!}
                    sub={tr('Dedicated car leg replaced by a ride that was already going')}
                    onOpen={open}
                  >
                    {state.request.inputs.trip ? (
                      <Toggle
                        label={tr('The car still went')}
                        checked={state.request.inputs.trip.original_runs}
                        onChange={(runs) => dispatch({ type: 'trip_runs', runs })}
                      />
                    ) : null}
                    <HowCalc receipt={receiptOf(plan, 'trip_direct_pm25')!} />
                  </ReceiptTile>
                ) : null}
                <CantChange action="commute" pinned={state.pinned.includes('commute')} onPin={pin} />
              </Card>
              <Card id="cook-h" level={3} icon={CookingPot} title={tr('Cooking: the same meal on LPG')}>
                {state.pinned.includes('cooking') ? <FreeTip plan={plan} /> : <MealTile plan={plan} onOpen={open} lang={lang} />}
                <CantChange action="cooking" pinned={state.pinned.includes('cooking')} onPin={pin} />
              </Card>
              <Card id="indoor-h" level={3} icon={House} title={tr('Indoors')}>
                <FreeTip plan={plan} />
                <p className="meta section">{tr(actionText('window_advice_withheld'))}</p>
                <details className="how" open>
                  <summary>{tr('Size a particle cleaner')}</summary>
                  <form
                    className="inline-fields section"
                    onSubmit={(e) => {
                      e.preventDefault();
                      dispatch({ type: 'room', room });
                    }}
                  >
                    {(['length_m', 'width_m', 'height_m'] as const).map((key) => (
                      <label key={key} className="field">
                        <span>{tr(key === 'length_m' ? 'Length (m)' : key === 'width_m' ? 'Width (m)' : 'Height (m)')}</span>
                        <input
                          inputMode="decimal"
                          pattern="[0-9]+(\.[0-9]+)?"
                          required
                          value={room[key]}
                          onChange={(e) => setRoom({ ...room, [key]: e.target.value })}
                        />
                      </label>
                    ))}
                    <Button variant="secondary" type="submit">
                      {tr('Size it')}
                    </Button>
                  </form>
                  {receiptOf(plan, 'smoke_cadr') ? (
                    <div className="section">
                      <ReceiptTile
                        title={tr('Room sizer')}
                        receipt={receiptOf(plan, 'smoke_cadr')!}
                        sub={<BaselineLine receipt={receiptOf(plan, 'smoke_cadr')!} />}
                        onOpen={open}
                      >
                        <HowCalc receipt={receiptOf(plan, 'smoke_cadr')!} />
                      </ReceiptTile>
                    </div>
                  ) : null}
                </details>
              </Card>
            </div>
          </section>
        </div>
      )}
      {drawer ? (
        <Suspense fallback={null}>
          <SourceDrawer
            source={drawer.source}
            evidence={drawer.evidence}
            onClose={() => {
              const opener = drawer.opener;
              setDrawer(null);
              opener.focus();
            }}
          />
        </Suspense>
      ) : null}
    </>
  );
}

/** Station short name and network, e.g. "Anand Vihar · DPCC". */
function stationShort(name: string): string {
  const network = name.split('-').at(-1)?.trim() ?? '';
  return `${name.split(',')[0] ?? name} · ${network}`;
}

/** The station hero: latest available reading with its hour, source and an honest status line. */
function StationHero({ conditions, place, onOpen }: { conditions: Conditions | null; place: string; onOpen: Opener }) {
  const tr = useT();
  if (conditions === null) return null;
  const hero = conditions.hero;
  if (conditions.station_state !== 'matched' || hero === null) {
    return (
      <section className="card station-hero" aria-labelledby="station-h">
        <p className="eyebrow">
          <RadioTower size={16} aria-hidden="true" /> Station
        </p>
        <h2 id="station-h">{tr('No station data for this locality yet')}</h2>
        {conditions.station && conditions.station_distance ? (
          <p className="meta">
            <Tx
              text="The nearest station with data, {station}, is {distance} away: too far to stand for {place}. The regional model below is an estimate for the wider area."
              parts={{ station: <EN>{conditions.station}</EN>, distance: <SlotValue slot={conditions.station_distance} />, place }}
            />
          </p>
        ) : (
          <p className="meta">{tr('The regional model below is an estimate for the wider area.')}</p>
        )}
      </section>
    );
  }
  const status =
    hero.status === 'live'
      ? tr('CPCB via OpenAQ · updated {age} ago', { age: hero.age ?? '' })
      : tr(
          conditions.live_feed
            ? 'Showing recorded readings from {date}'
            : 'Showing recorded readings from {date} · live station feed not connected',
          { date: hero.recorded_on ?? '' },
        );
  return (
    <section className="card station-hero" aria-labelledby="station-h">
      <p className="eyebrow">
        <RadioTower size={16} aria-hidden="true" /> {conditions.station ? <EN>{stationShort(conditions.station)}</EN> : ''}
      </p>
      <h2 id="station-h" className="station-hero__label">
        {tr('PM2.5 at the station')}
      </h2>
      {hero.slot ? (
        <p className="station-hero__value">
          <SlotValue slot={hero.slot} />
          <small lang="en">{hero.slot.period}</small>
        </p>
      ) : (
        <p className="station-hero__value">
          <small>{tr('No reading yet for this time of day.')}</small>
        </p>
      )}
      {conditions.station_distance ? (
        <p className="meta">
          <Tx text="{distance} from {place}" parts={{ distance: <SlotValue slot={conditions.station_distance} />, place }} />
        </p>
      ) : null}
      <p className="station-hero__status">{status}</p>
      {hero.status === 'recorded' && hero.hour && hero.recorded_on ? (
        <>
          <p className="meta">
            <Tx
              text="Latest hour at this time of day on {date} ({hour})"
              parts={{ date: <EN>{hero.recorded_on}</EN>, hour: <EN>{hero.hour}</EN> }}
            />
          </p>
          <details className="tip">
            <summary>{tr('How this replay works')}</summary>
            <p className="meta">
              {tr(
                'These readings were recorded on a past day. The hour shown is the latest one that had ended by the current time of day on that date, so it moves on through the day; nothing here is a reading from today.',
              )}
            </p>
          </details>
        </>
      ) : hero.status === 'recorded' ? (
        <p className="meta">{tr('Latest hour on record at or before this time of day.')}</p>
      ) : null}
      <div className="tile__foot">
        {hero.slot ? (
          <SourcePill
            id={hero.slot.source_id}
            evidence={hero.slot.evidence_kind}
            recordedOn={hero.recorded_on ?? undefined}
            onOpen={onOpen}
          />
        ) : null}
      </div>
    </section>
  );
}

/** The regional model card: clearly labelled, separate from station readings, never ranking unless QA passed. */
function RegionalCard({ conditions, onOpen }: { conditions: Conditions; onOpen: Opener }) {
  const tr = useT();
  const regional = conditions.regional;
  return (
    <Card id="regional-h" className="section regional" icon={Globe} title={tr('Regional model (CAMS) · not a station reading')}>
      {regional.state === 'available' && regional.current ? (
        <>
          <p className="regional__value">
            <SlotValue slot={regional.current} />{' '}
            <small>
              <Tx text="valid {period}" parts={{ period: <EN>{regional.current.period}</EN> }} />
            </small>
          </p>
          <p className="meta">
            {tr(regional.rank_eligible ? 'Fresh station readings agree, so this may rank times.' : rankReasonText(regional.rank_reason))}
          </p>
          <div className="tile__foot">
            <StateChip state="unknown" label="Model estimate" />
            <SourcePill id={regional.source_id} evidence={regional.evidence_kind} onOpen={onOpen} />
          </div>
        </>
      ) : (
        <p className="meta">{tr('The regional model is not available right now. Station readings and Help are unaffected.')}</p>
      )}
    </Card>
  );
}

function TailoredCard({ plan }: { plan: Plan }) {
  const tr = useT();
  const items = plan.action_ids.filter((id) => TAILORED_ACTIONS.includes(id));
  if (items.length === 0) return null;
  return (
    <Card id="tailored-h" className="section" icon={UserRound} title={tr('For your household')}>
      <ul className="stack-sm">
        {items.map((id) => (
          <li key={id}>{tr(actionText(id))}</li>
        ))}
      </ul>
      <p className="meta section">{tr('Chosen from your answers about who lives here, the fuel you use, your rooms and your budget.')}</p>
    </Card>
  );
}

function PlanContext({ plan }: { plan: Plan }) {
  const tr = useT();
  const date = slotOf(plan, 'replay.date');
  if (plan.station_state !== 'matched') return <p className="meta">{tr('No station data for this locality yet')}</p>;
  return (
    <p className="meta">
      {tr(plan.context.mode === 'archive' ? 'CPCB/DPCC station' : 'CPCB via OpenAQ')}
      {date ? (
        <>
          {' · '}
          <SlotValue slot={date} />
        </>
      ) : null}
    </p>
  );
}

function Headline({ plan }: { plan: Plan }) {
  const tr = useT();
  const best = slotOf(plan, 'window.best');
  if (plan.ranking?.state === 'ranked' && best) {
    return (
      <h2 className="hero__title">
        <Tx text="Move the errand to {time}" parts={{ time: <SlotValue slot={best} /> }} />
      </h2>
    );
  }
  return <h2 className="hero__title">{tr(reasonText(plan.ranking?.reason_id ?? 'no_flexible_event'))}</h2>;
}

function BaselineLine({ receipt }: { receipt: Receipt }) {
  if (receipt.baseline_slot && receipt.alternative_slot) {
    return (
      <>
        <SlotValue slot={receipt.baseline_slot} /> → <SlotValue slot={receipt.alternative_slot} />
      </>
    );
  }
  if (receipt.baseline_slot) {
    return (
      <>
        <Tx text="for {value}" parts={{ value: <SlotValue slot={receipt.baseline_slot} /> }} />
      </>
    );
  }
  return null;
}

function MissingHours({ plan }: { plan: Plan }) {
  const tr = useT();
  const missing = plan.series.filter((p) => p.status === 'missing');
  if (missing.length === 0) return null;
  return (
    <p className="missing-note">
      {missing.map((p) => (
        <span key={p.start}>{tr('{time}: no reading, not compared', { time: p.label })}</span>
      ))}
    </p>
  );
}

function MealTile({ plan, onOpen, lang }: { plan: Plan; onOpen: Opener; lang: 'en' | 'hi' | 'pa' }) {
  const meal = receiptOf(plan, 'meal_direct_pm25');
  if (!meal) return null;
  const range = meal.low_slot && meal.high_slot && meal.delta_slot && meal.state === 'estimated';
  return (
    <ReceiptTile
      title={t('pollutionRelease', lang)}
      receipt={meal}
      onOpen={onOpen}
      sub={
        range && meal.low_slot && meal.high_slot ? (
          <>
            <Tx
              text="per meal · range {low} to {high}"
              parts={{ low: <SlotValue slot={meal.low_slot} />, high: <SlotValue slot={meal.high_slot} /> }}
            />
          </>
        ) : undefined
      }
    >
      {range && meal.low_slot && meal.high_slot && meal.delta_slot ? (
        <RangeBar low={meal.low_slot} central={meal.delta_slot} high={meal.high_slot} />
      ) : null}
      <HowCalc receipt={meal} />
    </ReceiptTile>
  );
}

function OrderStrip({ plan, onOpen }: { plan: Plan; onOpen: Opener }) {
  const tr = useT();
  const order = plan.order;
  if (!order) return null;
  const date = order.slots.find((s) => s.id === 'order.date');
  const scopedDate = order.slots.find((s) => s.id === 'order.scoped_date');
  const scopedWindow = order.slots.find((s) => s.id === 'order.scoped_window');
  const latestHeld = plan.context.mode === 'latest' ? order.slots.find((s) => s.id === 'order.latest_held') : undefined;
  const aqi = order.slots.find((s) => s.id === 'order.aqi');
  const checked = order.slots.find((s) => s.id === 'order.checked');
  return (
    <section className="order-strip" aria-label={tr('Legal order on this date')}>
      <Shield size={22} aria-hidden="true" />
      <p className="order-strip__text">
        {tr(orderText(order.status))}
        {date ? (
          <>
            {' · '}
            <Tx text="order of {date}" parts={{ date: <SlotValue slot={date} /> }} />
          </>
        ) : null}
        {aqi ? (
          <span className="meta">
            {' · '}
            <SlotValue slot={aqi} />
          </span>
        ) : null}
      </p>
      {order.signed_url ? (
        <a href={order.signed_url} rel="noreferrer noopener" target="_blank">
          {tr('View signed order')}
        </a>
      ) : null}
      {checked ? (
        <span className="meta">
          <Tx text="last verified {date}" parts={{ date: <SlotValue slot={checked} /> }} />
        </span>
      ) : null}
      {scopedDate && scopedWindow ? (
        <p className="order-strip__scoped">
          <Tx
            text="The direction of {date} also stays in force for {window}: dust-raising demolition and outdoor construction are restricted across NCR, except exempted projects, and government and private offices in Delhi and nearby districts work with up to half their staff in person."
            parts={{ date: <SlotValue slot={scopedDate} />, window: <SlotValue slot={scopedWindow} /> }}
          />{' '}
          <SourcePill id={scopedDate.source_id} onOpen={onOpen} />
        </p>
      ) : null}
      {latestHeld ? (
        <p className="order-strip__scoped meta">
          <Tx text="Latest order we hold: {date} — check CAQM for newer orders." parts={{ date: <SlotValue slot={latestHeld} /> }} />
        </p>
      ) : null}
    </section>
  );
}

function StaleBanner({ conditions, reason }: { conditions: Conditions | null; reason: string }) {
  const tr = useT();
  const last = conditions?.hours?.at(-1);
  return (
    <Banner tone="warn">
      {last?.slot.period ? `${tr('Showing the last reading from {period}.', { period: last.slot.period })} ` : ''}
      {tr(reasonText(reason))}
    </Banner>
  );
}

/** Rendered AI or template lines with their mode tag and source pills. */
export function AiLines({ result, onOpen }: { result: AIResult; onOpen?: Opener }) {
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
