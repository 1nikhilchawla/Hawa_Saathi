/**
 * Today's plan sections: "Your best move today" with both receipts, the 24-hour chart and "More
 * ways to cut smoke", plus the tiles they share. Every number is a server slot or series value;
 * Planned in Today.tsx owns the fetched plan and every piece of screen state.
 */
import { CalendarClock, Car, CookingPot, House, Leaf, Lock } from 'lucide-react';
import type { Plan, Receipt, Slot } from './api';
import { AiLines } from './components/AiLines';
import DayChart from './components/DayChart';
import { RangeBar } from './components/RangeBar';
import { Button, Card, ReceiptTile, SlotValue, StateChip, Toast, Toggle, type SourceOpener } from './components/ui';
import { actionText, boundaryText, formulaText, reasonText, t } from './copy';
import { EN, Tx, useT } from './i18n';
import type { PinnableAction, ScreenProps } from './state';

type Opener = SourceOpener;
type Room = { length_m: string; width_m: string; height_m: string };

function receiptOf(plan: Plan, metric: string): Receipt | undefined {
  return plan.receipts.find((r) => r.metric === metric);
}

/** The plan slot with this ID, if the server sent one. */
export function slotOf(plan: Plan, id: string): Slot | undefined {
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

/** "Your best move today": the headline, both receipts, "Only after", the pin and Explain. */
export function PlanHero({
  plan,
  state,
  dispatch,
  open,
  after,
  setAfter,
  toast,
  setToast,
  why,
  explain,
}: Pick<ScreenProps, 'state' | 'dispatch'> & {
  plan: Plan;
  open: Opener;
  after: string;
  setAfter: (after: string) => void;
  toast: string | null;
  setToast: (toast: string) => void;
  why: 'idle' | 'loading';
  explain: () => void;
}) {
  const tr = useT();
  const lang = state.request.profile.language;
  const pin = (action: PinnableAction) => dispatch({ type: 'pin', action });
  const recordedOn = slotOf(plan, 'replay.date')?.display;
  return (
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
  );
}

/** Outdoor particles by hour on the recorded day, when the plan has a series. */
export function ChartCard({ plan }: { plan: Plan }) {
  if (plan.series.length === 0 || !plan.markers) return null;
  return (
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
      <DayChart series={plan.series} markers={plan.markers} dateLabel={slotOf(plan, 'replay.date')?.display ?? plan.context.as_of} />
    </Card>
  );
}

/** "More ways to cut smoke": the commute swap, the same meal on LPG and the indoor sizer. */
export function MoreWays({
  plan,
  state,
  dispatch,
  open,
  room,
  setRoom,
}: Pick<ScreenProps, 'state' | 'dispatch'> & { plan: Plan; open: Opener; room: Room; setRoom: (room: Room) => void }) {
  const tr = useT();
  const lang = state.request.profile.language;
  const pin = (action: PinnableAction) => dispatch({ type: 'pin', action });
  return (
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
