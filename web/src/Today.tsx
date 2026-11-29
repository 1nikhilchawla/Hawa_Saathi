/**
 * Today: with no household yet, the onboarding call-to-action. Otherwise a greeting, the station
 * hero (latest available reading with an honest status line), the plan hero with both receipts,
 * the regional model card (never a station reading), the 24-hour chart, the legal order and more
 * ways to cut smoke. Every number is a server slot or series value.
 */
import { Globe, House, RadioTower, RotateCcw, Shield, UserRound } from 'lucide-react';
import { Suspense, lazy, useEffect, useState } from 'react';
import { ApiError, fetchAI, fetchConditions, fetchPlan, fetchReplay, type Conditions, type Plan, type Source } from './api';
import { SourcePill } from './components/SourcePill';
import { Banner, Button, Card, Skeleton, StateChip, SlotValue, type SourceOpener } from './components/ui';
import { TAILORED_ACTIONS, actionText, orderText, rankReasonText, reasonText, t } from './copy';
import { EN, Tx, useT } from './i18n';
import { localityLabel } from './localities';
import { ChartCard, MoreWays, PlanHero, slotOf } from './PlanSections';
import { ExampleBanner } from './Profile';
import type { ScreenProps } from './state';

const SourceDrawer = lazy(() => import('./components/SourceDrawer'));
type Opener = SourceOpener;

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

/** The plan for a set-up household: fetched once per change, with the example fallback offline. */
function usePlan(state: ScreenProps['state'], dispatch: ScreenProps['dispatch'], blocked: boolean) {
  const [failure, setFailure] = useState<{ generation: number; kind: 'offline' | 'error' } | null>(null);
  const [fallback, setFallback] = useState<Plan | null>(null);
  const [retry, setRetry] = useState(0);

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
          const replay = await fetchReplay(controller.signal);
          if (!controller.signal.aborted) setFallback(replay);
        } catch {
          if (!controller.signal.aborted) setFallback(null);
        }
      });
    return () => controller.abort();
  }, [state.request, state.plan, state.generation, state.household, blocked, dispatch, retry]);

  const failed = failure?.generation === state.generation ? failure.kind : null;
  return { plan: state.plan ?? fallback, failed, loading: state.plan === null && failed === null, retryPlan: () => setRetry(retry + 1) };
}

/** Station conditions for the request's place, mode and date; null until they arrive or on failure. */
function useConditions(context: ScreenProps['state']['request']['context']): Conditions | null {
  const [conditions, setConditions] = useState<Conditions | null>(null);
  useEffect(() => {
    const { locality, mode, as_of } = context;
    const controller = new AbortController();
    fetchConditions(locality, mode, as_of, controller.signal)
      .then(setConditions)
      .catch(() => setConditions(null));
    return () => controller.abort();
  }, [context]);
  return conditions;
}

function Planned({ state, dispatch, navigate }: ScreenProps) {
  const tr = useT();
  const lang = state.request.profile.language;
  const blocked = state.safety !== null && state.safety.state !== 'clear';
  const { plan, failed, loading, retryPlan } = usePlan(state, dispatch, blocked);
  const conditions = useConditions(state.request.context);
  const [after, setAfter] = useState('');
  const [room, setRoom] = useState(() => {
    const dims = state.request.inputs.room;
    return dims ? { length_m: dims.length_m, width_m: dims.width_m, height_m: dims.height_m } : { length_m: '', width_m: '', height_m: '' };
  });
  const [why, setWhy] = useState<'idle' | 'loading'>('idle');
  const [drawer, setDrawer] = useState<{ source: Source; opener: HTMLButtonElement; evidence?: string | undefined } | null>(null);
  const [toast, setToast] = useState<string | null>(null);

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

  const open: Opener = (source, opener, evidence) => setDrawer({ source, opener, evidence });
  const place = localityLabel(state.request.profile.locality, lang) ?? '';

  async function explain() {
    if (!state.plan) return;
    const generation = state.generation;
    setWhy('loading');
    try {
      const result = await fetchAI('explain', { plan_request: state.request, focus: 'time', consent: state.consent });
      dispatch({ type: 'explain', result, generation });
    } catch {
      dispatch({ type: 'explain', result: null, generation });
    } finally {
      setWhy('idle');
    }
  }

  return (
    <>
      <div className="page-head">
        <h1>{conditions ? t(`greeting_${conditions.greeting}`, lang) : t('navToday', lang)}</h1>
        <p>{tr("Your household's air and routine in {place}", { place })}</p>
        {/* Reserve the context line's space while the plan loads, so nothing below moves. */}
        {plan ? (
          <PlanContext plan={plan} />
        ) : (
          <p className="meta" aria-hidden="true">
            {' '}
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
            <Button small variant="secondary" icon={RotateCcw} onClick={retryPlan}>
              {tr('Try again')}
            </Button>
          }
        >
          {tr('The plan could not be built. Check your inputs on Household.')}
        </Banner>
      ) : null}
      {/* The answer leads. While the plan loads, only the skeletons hold its place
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
          <PlanHero
            plan={plan}
            state={state}
            dispatch={dispatch}
            open={open}
            after={after}
            setAfter={setAfter}
            toast={toast}
            setToast={setToast}
            why={why}
            explain={explain}
          />
          <StationHero conditions={conditions} place={place} onOpen={open} />
          {plan.ranking?.reason_id.startsWith('latest_') ? <StaleBanner conditions={conditions} reason={plan.ranking.reason_id} /> : null}
          {conditions ? <RegionalCard conditions={conditions} onOpen={open} /> : null}
          <ChartCard plan={plan} />
          <OrderStrip plan={plan} onOpen={open} />
          <TailoredCard plan={plan} />
          <MoreWays plan={plan} state={state} dispatch={dispatch} open={open} room={room} setRoom={setRoom} />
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
