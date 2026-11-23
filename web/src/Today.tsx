/**
 * Today: the ranked window, the two receipts, "I can't change this" beside every action,
 * commute, cooking and indoor cards, an order card, the Why drawer and the sources drawer.
 */
import { useEffect, useState } from 'react';
import {
  ApiError,
  fetchAI,
  fetchConditions,
  fetchPlan,
  fetchReplay,
  fetchSource,
  type AIResult,
  type Conditions,
  type Plan,
  type Receipt,
  type Slot,
  type Source,
} from './api';
import { actionText, langAttr, orderText, reasonText, t } from './copy';
import { ReceiptCard, SlotValue } from './Receipt';
import type { PinnableAction, ScreenProps } from './state';

function receiptOf(plan: Plan, metric: string): Receipt | undefined {
  return plan.receipts.find((r) => r.metric === metric);
}

function slotOf(plan: Plan, id: string): Slot | undefined {
  return plan.slots.find((s) => s.id === id);
}

function CantChange({ action, pinned, onPin }: { action: PinnableAction; pinned: boolean; onPin: (a: PinnableAction) => void }) {
  return (
    <button type="button" className="cant" aria-pressed={pinned} disabled={pinned} onClick={() => onPin(action)}>
      {pinned ? 'Kept as it is' : "I can't change this"}
    </button>
  );
}

/** The Today screen. */
export default function Today({ state, dispatch, navigate }: ScreenProps) {
  const lang = state.request.profile.language;
  const [failure, setFailure] = useState<{ generation: number; kind: 'offline' | 'error' } | null>(null);
  const [fallback, setFallback] = useState<Plan | null>(null);
  const [conditions, setConditions] = useState<Conditions | null>(null);
  const [after, setAfter] = useState('');
  const [room, setRoom] = useState(state.request.inputs.room ?? { length_m: '', width_m: '', height_m: '' });
  const [why, setWhy] = useState<'idle' | 'loading'>('idle');
  const [sources, setSources] = useState<Source[]>([]);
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
  }, [state.request, state.plan, state.generation, blocked, dispatch]);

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
        <h1>{t('navToday', lang)}</h1>
        <p role="status">Planning is paused for safety. </p>
        <button type="button" onClick={() => navigate('help')}>
          {t('getHelp', lang)}
        </button>
      </>
    );
  }

  const plan = state.plan ?? fallback;
  const failed = failure?.generation === state.generation ? failure.kind : null;
  const status = state.plan === null && failed === null ? 'loading' : (failed ?? 'idle');
  const pin = (action: PinnableAction) => dispatch({ type: 'pin', action });

  async function explain() {
    if (!state.plan) return;
    setWhy('loading');
    try {
      const result: AIResult = await fetchAI('explain', { plan_request: state.request, focus: 'time', consent: state.consent });
      dispatch({ type: 'explain', result });
    } catch {
      dispatch({ type: 'explain', result: null });
    } finally {
      setWhy('idle');
    }
  }

  async function openSources() {
    if (!plan || sources.length > 0) return;
    const records = await Promise.all(plan.source_ids.map((id) => fetchSource(id).catch(() => null)));
    setSources(records.filter((r): r is Source => r !== null));
  }

  return (
    <>
      <h1>{t('navToday', lang)}</h1>
      {status === 'loading' ? (
        <p role="status" aria-live="polite">
          {t('loading', lang)}
        </p>
      ) : null}
      {status === 'offline' ? <p role="status">{t('offline', lang)} Your changes will be recalculated when you are back online.</p> : null}
      {status === 'error' ? <p role="status">The plan could not be built. Check your inputs on My household.</p> : null}
      {plan === null ? null : (
        <div aria-busy={status === 'loading'}>
          <PlanHeader plan={plan} />
          <OrderCard plan={plan} />
          <section className="card" aria-labelledby="errand-h">
            <h2 id="errand-h">Errand</h2>
            <p>
              Fixed:{' '}
              {plan.fixed_events.map((id) => {
                const w = state.request.inputs.event_windows.find((x) => x.event === id);
                return (
                  <span key={id} className="chip">
                    <span aria-hidden="true">📌 </span>
                    {id === 'pickup' ? 'School pickup' : id} {w ? w.start : ''}
                  </span>
                );
              })}
            </p>
            <ErrandAction plan={plan} />
            <div className="row">
              <label>
                Only after
                <input type="time" step={900} value={after} onChange={(e) => setAfter(e.target.value)} />
              </label>
              <button type="button" disabled={after === ''} onClick={() => dispatch({ type: 'constraint', after })}>
                Apply
              </button>
              <button type="button" onClick={() => dispatch({ type: 'constraint', after: null })}>
                Clear
              </button>
              <CantChange action="errand" pinned={state.pinned.includes('errand')} onPin={pin} />
            </div>
            <MissingHours conditions={conditions} />
            <div className="receipts">
              {receiptOf(plan, 'outdoor_contact') ? (
                <ReceiptCard title={t('airBreathe', lang)} receipt={receiptOf(plan, 'outdoor_contact')!} />
              ) : null}
              {receiptOf(plan, 'errand_direct_pm25') ? (
                <ReceiptCard title={t('pollutionRelease', lang)} receipt={receiptOf(plan, 'errand_direct_pm25')!} />
              ) : null}
            </div>
          </section>

          <section className="card" aria-labelledby="commute-h">
            <h2 id="commute-h">Commute: share the ride that is already going</h2>
            {state.pinned.includes('commute') ? (
              <p>Kept as it is. No saving is claimed for a change that did not happen.</p>
            ) : receiptOf(plan, 'trip_direct_pm25') ? (
              <ReceiptCard
                title={t('pollutionRelease', lang)}
                receipt={receiptOf(plan, 'trip_direct_pm25')!}
                extra={
                  <label className="choice">
                    <input
                      type="checkbox"
                      checked={state.request.inputs.trip?.original_runs ?? false}
                      onChange={(e) => dispatch({ type: 'trip_runs', runs: e.target.checked })}
                    />
                    The car still went
                  </label>
                }
              />
            ) : null}
            <CantChange action="commute" pinned={state.pinned.includes('commute')} onPin={pin} />
          </section>

          <section className="card" aria-labelledby="cook-h">
            <h2 id="cook-h">Cooking: the same meal on LPG</h2>
            {state.pinned.includes('cooking') ? (
              <p>Kept as it is. No saving is claimed for a change that did not happen.</p>
            ) : receiptOf(plan, 'meal_direct_pm25') ? (
              <ReceiptCard title={t('pollutionRelease', lang)} receipt={receiptOf(plan, 'meal_direct_pm25')!} />
            ) : null}
            <CantChange action="cooking" pinned={state.pinned.includes('cooking')} onPin={pin} />
          </section>

          <section className="card" aria-labelledby="indoor-h">
            <h2 id="indoor-h">Indoors</h2>
            {plan.free_action_id ? (
              <p className="free">
                <span aria-hidden="true">🌿 </span>
                {actionText(plan.free_action_id)}
              </p>
            ) : null}
            <p>{actionText('window_advice_withheld')}</p>
            <form
              className="row"
              onSubmit={(e) => {
                e.preventDefault();
                dispatch({ type: 'room', room });
              }}
            >
              {(['length_m', 'width_m', 'height_m'] as const).map((key) => (
                <label key={key}>
                  {key === 'length_m' ? 'Length (m)' : key === 'width_m' ? 'Width (m)' : 'Height (m)'}
                  <input
                    inputMode="decimal"
                    pattern="[0-9]+(\.[0-9]+)?"
                    required
                    value={room[key]}
                    onChange={(e) => setRoom({ ...room, [key]: e.target.value })}
                  />
                </label>
              ))}
              <button type="submit">Size a particle cleaner</button>
            </form>
            {receiptOf(plan, 'smoke_cadr') ? <ReceiptCard title="Room sizer" receipt={receiptOf(plan, 'smoke_cadr')!} /> : null}
          </section>

          <details className="card">
            <summary>Why this plan?</summary>
            <button type="button" onClick={explain} disabled={why === 'loading' || state.plan === null}>
              {why === 'loading' ? t('loading', lang) : 'Explain'}
            </button>
            {state.explain ? <AiLines result={state.explain} /> : null}
          </details>

          <details className="card" onToggle={openSources}>
            <summary>Sources</summary>
            <ul>
              {sources.map((s) => (
                <li key={s.id}>
                  <a href={s.url.startsWith('https://') ? s.url : undefined} rel="noreferrer noopener" target="_blank">
                    {s.publisher}
                  </a>{' '}
                  ({s.year}) — {s.locator}
                </li>
              ))}
            </ul>
          </details>
        </div>
      )}
    </>
  );
}

function ErrandAction({ plan }: { plan: Plan }) {
  const best = slotOf(plan, 'window.best');
  if (plan.ranking?.state === 'ranked' && best) {
    return (
      <p className="action">
        Move the errand to <SlotValue slot={best} />.
      </p>
    );
  }
  return <p className="action">{reasonText(plan.ranking?.reason_id ?? 'no_flexible_event')}</p>;
}

function PlanHeader({ plan }: { plan: Plan }) {
  const date = plan.slots.find((s) => s.id === 'replay.date');
  return (
    <p className="evidence">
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

function OrderCard({ plan }: { plan: Plan }) {
  const order = plan.order;
  if (!order) return null;
  const date = order.slots.find((s) => s.id === 'order.date');
  const aqi = order.slots.find((s) => s.id === 'order.aqi');
  return (
    <section className="card order" aria-labelledby="order-h">
      <h2 id="order-h">Legal order on this date</h2>
      <p>{orderText(order.status)}</p>
      {date ? (
        <p>
          Order of <SlotValue slot={date} />
          {aqi ? (
            <>
              {' '}
              (city AQI stated in the order: {aqi.display}, {aqi.unit.replace('city AQI as stated in the order ', '')})
            </>
          ) : null}
        </p>
      ) : null}
      {order.signed_url ? (
        <p>
          <a href={order.signed_url} rel="noreferrer noopener" target="_blank">
            Signed order (CAQM)
          </a>
        </p>
      ) : null}
      {order.slots.find((s) => s.id === 'order.checked') ? (
        <p className="provenance">
          last verified <SlotValue slot={order.slots.find((s) => s.id === 'order.checked')!} />
        </p>
      ) : null}
    </section>
  );
}

function MissingHours({ conditions }: { conditions: Conditions | null }) {
  const missing = conditions?.hours?.filter((h) => h.quality === 'missing') ?? [];
  if (missing.length === 0) return null;
  return (
    <ul className="missing">
      {missing.map((h) => (
        <li key={h.slot.id}>
          <span aria-hidden="true">? </span>
          {h.slot.period}: no reading, not compared
        </li>
      ))}
    </ul>
  );
}

/** Rendered AI or template lines with their mode label and sources. */
export function AiLines({ result }: { result: AIResult }) {
  const label =
    result.mode === 'model'
      ? 'AI-written wording; every number is filled in by the server'
      : result.mode === 'abstained'
        ? 'No answer: the reviewed sources do not cover this'
        : `Standard template${result.reason ? ` (${result.reason})` : ''}`;
  return (
    <div className="ai-lines" aria-live="polite">
      <p className="mode-tag">{label}</p>
      {result.rendered.map((line, index) => (
        <p key={index} lang={langAttr(line.lang)}>
          {line.text}
        </p>
      ))}
      {result.citations.length > 0 ? <p className="provenance">sources {result.citations.join(', ')}</p> : null}
    </div>
  );
}
