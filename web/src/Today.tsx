/**
 * Today: lead with the answer (plan hero with both receipts), then the evidence (24-hour chart,
 * legal order), then more ways to cut smoke. Every number is a server slot or series value.
 */
import { CalendarClock, Car, CookingPot, House, Leaf, Lock, RotateCcw, Shield, UserRound } from 'lucide-react';
import { Suspense, lazy, useEffect, useState, type ReactNode } from 'react';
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
import { SourcePills } from './components/SourcePill';
import { Banner, Button, Card, Skeleton, StateChip, Toast, Toggle, ReceiptTile, SlotValue } from './components/ui';
import { TAILORED_ACTIONS, actionText, boundaryText, formulaText, langAttr, orderText, reasonText, t } from './copy';
import type { PinnableAction, ScreenProps } from './state';

const SourceDrawer = lazy(() => import('./components/SourceDrawer'));
type Opener = (source: Source, opener: HTMLButtonElement) => void;

function receiptOf(plan: Plan, metric: string): Receipt | undefined {
  return plan.receipts.find((r) => r.metric === metric);
}

function slotOf(plan: Plan, id: string): Slot | undefined {
  return plan.slots.find((s) => s.id === id);
}

/** "How we calculated this": formula, sources, evidence, period and limitation. */
function HowCalc({ receipt, onOpen }: { receipt: Receipt; onOpen: Opener }) {
  return (
    <details className="how">
      <summary>How we calculated this</summary>
      <dl>
        <dt>Method</dt>
        <dd>{formulaText(receipt.metric)}</dd>
        <dt>Sources</dt>
        <dd>
          <SourcePills ids={receipt.source_ids} onOpen={onOpen} />
        </dd>
        <dt>Evidence</dt>
        <dd>{receipt.evidence_kind}</dd>
        {receipt.period ? (
          <>
            <dt>Period</dt>
            <dd>{receipt.period}</dd>
          </>
        ) : null}
        <dt>Limits</dt>
        <dd>{boundaryText(receipt.boundary)}</dd>
      </dl>
    </details>
  );
}

/** The tertiary "I can't change this" control, or the kept-as-is chip once used. */
function CantChange({ action, pinned, onPin }: { action: PinnableAction; pinned: boolean; onPin: (a: PinnableAction) => void }) {
  if (pinned) {
    return (
      <span className="kept">
        <StateChip state="blocked" label="Kept as is — saving removed" />
      </span>
    );
  }
  return (
    <Button variant="tertiary" icon={Lock} onClick={() => onPin(action)}>
      I can&apos;t change this
    </Button>
  );
}

function FreeTip({ plan }: { plan: Plan }) {
  if (!plan.free_action_id) return null;
  return (
    <div className="free-tip">
      <Leaf size={22} aria-hidden="true" />
      <p>
        <span className="badge-free">Free</span>
        {actionText(plan.free_action_id)}
      </p>
    </div>
  );
}

/** The Today screen. */
export default function Today({ state, dispatch, navigate }: ScreenProps) {
  const lang = state.request.profile.language;
  const [failure, setFailure] = useState<{ generation: number; kind: 'offline' | 'error' } | null>(null);
  const [fallback, setFallback] = useState<Plan | null>(null);
  const [conditions, setConditions] = useState<Conditions | null>(null);
  const [retry, setRetry] = useState(0);
  const [after, setAfter] = useState('');
  const [room, setRoom] = useState(state.request.inputs.room ?? { length_m: '', width_m: '', height_m: '' });
  const [why, setWhy] = useState<'idle' | 'loading'>('idle');
  const [drawer, setDrawer] = useState<{ source: Source; opener: HTMLButtonElement } | null>(null);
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
        try {
          setFallback(await fetchReplay());
        } catch {
          setFallback(null);
        }
      });
    return () => controller.abort();
  }, [state.request, state.plan, state.generation, blocked, dispatch, retry]);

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
          Planning is paused for safety.
        </Banner>
      </>
    );
  }

  const plan = state.plan ?? fallback;
  const failed = failure?.generation === state.generation ? failure.kind : null;
  const loading = state.plan === null && failed === null;
  const pin = (action: PinnableAction) => dispatch({ type: 'pin', action });
  const open: Opener = (source, opener) => setDrawer({ source, opener });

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
        <h1>{t('navToday', lang)}</h1>
        {plan ? <PlanContext plan={plan} /> : null}
      </div>
      {failed === 'offline' ? (
        <Banner tone="offline">{t('offline', lang)} Your changes will be recalculated when you are back online.</Banner>
      ) : null}
      {failed === 'error' ? (
        <Banner
          tone="error"
          action={
            <Button small variant="secondary" icon={RotateCcw} onClick={() => setRetry(retry + 1)}>
              Try again
            </Button>
          }
        >
          The plan could not be built. Check your inputs on Household.
        </Banner>
      ) : null}
      {plan?.ranking?.reason_id.startsWith('latest_') ? <StaleBanner conditions={conditions} reason={plan.ranking.reason_id} /> : null}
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
          <section className="hero" aria-labelledby="hero-eyebrow">
            <p className="eyebrow" id="hero-eyebrow">
              Your best move today
            </p>
            <Headline plan={plan} />
            <MissingHours plan={plan} />
            <div className="grid-2">
              {receiptOf(plan, 'outdoor_contact') ? (
                <ReceiptTile
                  title={t('airBreathe', lang)}
                  receipt={receiptOf(plan, 'outdoor_contact')!}
                  sub={<BaselineLine receipt={receiptOf(plan, 'outdoor_contact')!} />}
                >
                  <HowCalc receipt={receiptOf(plan, 'outdoor_contact')!} onOpen={open} />
                </ReceiptTile>
              ) : null}
              {receiptOf(plan, 'errand_direct_pm25') ? (
                <ReceiptTile title={t('pollutionRelease', lang)} receipt={receiptOf(plan, 'errand_direct_pm25')!}>
                  <HowCalc receipt={receiptOf(plan, 'errand_direct_pm25')!} onOpen={open} />
                </ReceiptTile>
              ) : null}
            </div>
            <div className="actions">
              {plan.ranking?.state === 'ranked' && slotOf(plan, 'window.best') ? (
                <Button
                  variant="primary"
                  icon={CalendarClock}
                  onClick={() => setToast(`Planned for ${slotOf(plan, 'window.best')?.display ?? ''}`)}
                >
                  Use this time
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
                  <span>Only after</span>
                  <input type="time" step={900} value={after} onChange={(e) => setAfter(e.target.value)} />
                </label>
                <Button variant="secondary" type="submit" disabled={after === ''}>
                  Apply
                </Button>
                <Button variant="tertiary" onClick={() => dispatch({ type: 'constraint', after: null })}>
                  Clear
                </Button>
              </form>
              <CantChange action="errand" pinned={state.pinned.includes('errand')} onPin={pin} />
            </div>
            <Toast message={toast} />
            {state.pinned.includes('errand') ? <FreeTip plan={plan} /> : null}
            <div className="actions">
              <Button variant="tertiary" onClick={explain} loading={why === 'loading'} disabled={state.plan === null}>
                {why === 'loading' ? t('loading', lang) : 'Explain this plan'}
              </Button>
            </div>
            {state.explain ? <AiLines result={state.explain} onOpen={open} /> : null}
          </section>

          {plan.series.length > 0 && plan.markers ? (
            <Card
              id="chart-h"
              className="section"
              title={
                <>
                  Air at {plan.matched_station?.name.split(',')[0] ?? 'the station'} on{' '}
                  {slotOf(plan, 'replay.date')?.display ?? plan.context.as_of} (hourly station readings)
                </>
              }
            >
              <DayChart
                series={plan.series}
                markers={plan.markers}
                dateLabel={slotOf(plan, 'replay.date')?.display ?? plan.context.as_of}
              />
            </Card>
          ) : null}

          <OrderStrip plan={plan} />

          <TailoredCard plan={plan} />

          <section className="section" aria-labelledby="more-h">
            <h2 id="more-h">More ways to cut smoke</h2>
            <div className="grid-3">
              <Card id="commute-h" level={3} icon={Car} title="Commute: share the ride that is already going">
                {state.pinned.includes('commute') ? (
                  <FreeTip plan={plan} />
                ) : receiptOf(plan, 'trip_direct_pm25') ? (
                  <ReceiptTile
                    title={t('pollutionRelease', lang)}
                    receipt={receiptOf(plan, 'trip_direct_pm25')!}
                    sub="Dedicated car leg replaced by a ride that was already going"
                  >
                    <Toggle
                      label="The car still went"
                      checked={state.request.inputs.trip?.original_runs ?? false}
                      onChange={(runs) => dispatch({ type: 'trip_runs', runs })}
                    />
                    <HowCalc receipt={receiptOf(plan, 'trip_direct_pm25')!} onOpen={open} />
                  </ReceiptTile>
                ) : null}
                <CantChange action="commute" pinned={state.pinned.includes('commute')} onPin={pin} />
              </Card>
              <Card id="cook-h" level={3} icon={CookingPot} title="Cooking: the same meal on LPG">
                {state.pinned.includes('cooking') ? <FreeTip plan={plan} /> : <MealTile plan={plan} onOpen={open} lang={lang} />}
                <CantChange action="cooking" pinned={state.pinned.includes('cooking')} onPin={pin} />
              </Card>
              <Card id="indoor-h" level={3} icon={House} title="Indoors">
                <FreeTip plan={plan} />
                <p className="meta section">{actionText('window_advice_withheld')}</p>
                <details className="how" open>
                  <summary>Size a particle cleaner</summary>
                  <form
                    className="inline-fields section"
                    onSubmit={(e) => {
                      e.preventDefault();
                      dispatch({ type: 'room', room });
                    }}
                  >
                    {(['length_m', 'width_m', 'height_m'] as const).map((key) => (
                      <label key={key} className="field">
                        <span>{key === 'length_m' ? 'Length (m)' : key === 'width_m' ? 'Width (m)' : 'Height (m)'}</span>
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
                      Size it
                    </Button>
                  </form>
                  {receiptOf(plan, 'smoke_cadr') ? (
                    <div className="section">
                      <ReceiptTile
                        title="Room sizer"
                        receipt={receiptOf(plan, 'smoke_cadr')!}
                        sub={<BaselineLine receipt={receiptOf(plan, 'smoke_cadr')!} />}
                      >
                        <HowCalc receipt={receiptOf(plan, 'smoke_cadr')!} onOpen={open} />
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

function TailoredCard({ plan }: { plan: Plan }) {
  const items = plan.action_ids.filter((id) => TAILORED_ACTIONS.includes(id));
  if (items.length === 0) return null;
  return (
    <Card id="tailored-h" className="section" icon={UserRound} title="For your household">
      <ul className="stack-sm">
        {items.map((id) => (
          <li key={id}>{actionText(id)}</li>
        ))}
      </ul>
      <p className="meta section">Chosen from your answers about who lives here, the fuel you use, your rooms and your budget.</p>
    </Card>
  );
}

function PlanContext({ plan }: { plan: Plan }) {
  const date = slotOf(plan, 'replay.date');
  return (
    <p className="meta">
      {plan.context.mode === 'archive' ? 'Archived observation' : 'Latest data'}
      {date ? (
        <>
          {' · '}
          <SlotValue slot={date} />
        </>
      ) : null}
      {plan.matched_station ? ` · ${plan.matched_station.name}` : ' · no station mapped'}
      {plan.context.mode === 'archive' ? ' · on this date' : ''}
    </p>
  );
}

function Headline({ plan }: { plan: Plan }) {
  const best = slotOf(plan, 'window.best');
  if (plan.ranking?.state === 'ranked' && best) {
    return (
      <h2 className="hero__title">
        Move the errand to <SlotValue slot={best} />
      </h2>
    );
  }
  return <h2 className="hero__title">{reasonText(plan.ranking?.reason_id ?? 'no_flexible_event')}</h2>;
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
        for <SlotValue slot={receipt.baseline_slot} />
      </>
    );
  }
  return null;
}

function MissingHours({ plan }: { plan: Plan }) {
  const missing = plan.series.filter((p) => p.status === 'missing');
  if (missing.length === 0) return null;
  return (
    <p className="missing-note">
      {missing.map((p) => (
        <span key={p.start}>{p.label}: no reading, not compared</span>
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
      sub={
        range && meal.low_slot && meal.high_slot ? (
          <>
            per meal · range <SlotValue slot={meal.low_slot} /> to <SlotValue slot={meal.high_slot} />
          </>
        ) : undefined
      }
    >
      {range && meal.low_slot && meal.high_slot && meal.delta_slot ? (
        <RangeBar low={meal.low_slot} central={meal.delta_slot} high={meal.high_slot} />
      ) : null}
      <HowCalc receipt={meal} onOpen={onOpen} />
    </ReceiptTile>
  );
}

function OrderStrip({ plan }: { plan: Plan }) {
  const order = plan.order;
  if (!order) return null;
  const date = order.slots.find((s) => s.id === 'order.date');
  const aqi = order.slots.find((s) => s.id === 'order.aqi');
  const checked = order.slots.find((s) => s.id === 'order.checked');
  return (
    <section className="order-strip" aria-label="Legal order on this date">
      <Shield size={22} aria-hidden="true" />
      <p className="order-strip__text">
        {orderText(order.status)}
        {date ? (
          <>
            {' · order of '}
            <SlotValue slot={date} />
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
          View signed order
        </a>
      ) : null}
      {checked ? (
        <span className="meta">
          last verified <SlotValue slot={checked} />
        </span>
      ) : null}
    </section>
  );
}

function StaleBanner({ conditions, reason }: { conditions: Conditions | null; reason: string }) {
  const last = conditions?.hours?.at(-1);
  return (
    <Banner tone="warn">
      {last?.slot.period ? `Showing the last reading from ${last.slot.period}. ` : ''}
      {reasonText(reason)}
    </Banner>
  );
}

/** Rendered AI or template lines with their mode tag and source pills. */
export function AiLines({ result, onOpen, tag }: { result: AIResult; onOpen?: Opener; tag?: ReactNode }) {
  const label =
    tag ??
    (result.mode === 'model'
      ? 'AI-written · numbers checked by the app'
      : result.mode === 'abstained'
        ? "We don't have a reliable source for that"
        : `Standard template${result.reason ? ` (${result.reason})` : ''}`);
  return (
    <div className={`card section ${result.mode === 'abstained' ? 'answer--abstain' : ''}`} aria-live="polite">
      <p>
        <StateChip
          state={result.mode === 'model' ? 'simulated' : result.mode === 'abstained' ? 'unknown' : 'estimated'}
          label={String(label)}
        />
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
          <p className="meta">Sources</p>
          {onOpen ? <SourcePills ids={result.citations} onOpen={onOpen} /> : <p className="meta">sources {result.citations.join(', ')}</p>}
        </div>
      ) : null}
    </div>
  );
}
