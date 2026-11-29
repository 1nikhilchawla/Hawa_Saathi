/**
 * In-memory household state. Nothing private is persisted: reset or reload clears it, and the
 * service worker never caches profile or AI bodies.
 *
 * A first visit starts with no household. The family either fills the blank setup (their own
 * entries, labelled "Your entry") or loads the example household (labelled "Example"). The two
 * never mix: "Enter my details" clears every example value.
 */
import demo from '../../data/demo.json';
import type { AIResult, Consent, HouseholdEvent, Plan, PlanRequest, SafetyFlagsBody } from './api';
import type { SafetyResult } from './safety';

/** Actions the family can mark with "I can't change this". */
export type PinnableAction = 'errand' | 'commute' | 'cooking';

/** Whose household this is. */
export type HouseholdKind = 'none' | 'example' | 'user';

/** Questions that must be answered explicitly before planning (no default answer). */
export interface Answered {
  locality: boolean;
  burning: boolean;
  ventilation: boolean;
}

/** Whole-app state. */
export interface AppState {
  household: HouseholdKind;
  answered: Answered;
  /** True once the example is loaded or the family pressed "Build my plan". */
  ready: boolean;
  request: PlanRequest;
  consent: Consent;
  plan: Plan | null;
  explain: AIResult | null;
  notice: AIResult | null;
  pinned: PinnableAction[];
  safety: SafetyResult | null;
  generation: number;
}

const NOT_ANSWERED: Answered = { locality: false, burning: false, ventilation: false };
const ALL_ANSWERED: Answered = { locality: true, burning: true, ventilation: true };

/** Combustion answers that put the household into emergency help. */
const COMBUSTION: SafetyFlagsBody['burning_now'][] = ['charcoal', 'biomass', 'gas_heater', 'kerosene'];

const RANK: Record<SafetyResult['state'], number> = { clear: 0, clarify: 1, urgent: 2, emergency: 3 };

/** True for an emergency or urgent result (help on screen, planning paused). */
export function isActive(result: SafetyResult | null): boolean {
  return result !== null && RANK[result.state] >= RANK.urgent;
}

/**
 * Combine a new gate result with the session's. An active emergency is session-level: later
 * answers can raise it or add kinds at the same level, never lower or clear it. Only the
 * explicit "Leave safety help → Yes" (`leave_safety`) does that.
 */
function combine(current: SafetyResult | null, next: SafetyResult): SafetyResult {
  if (current === null || !isActive(current) || RANK[next.state] > RANK[current.state]) return next;
  if (RANK[next.state] < RANK[current.state]) return current;
  const union = (a: string[], b: string[]) => [...new Set([...a, ...b])];
  return { ...current, kinds: union(current.kinds, next.kinds), templateIds: union(current.templateIds, next.templateIds) };
}

/** An active alert survives loading the example, entering details and resetting data. */
function keepActive(safety: SafetyResult | null): SafetyResult | null {
  return isActive(safety) ? safety : null;
}

/** True when the burning answer is a fuel burning indoors right now. */
export function isCombustion(value: SafetyFlagsBody['burning_now']): boolean {
  return COMBUSTION.includes(value);
}

/** Build the example household request from `data/demo.json` (inputs only), in the chosen language. */
export function demoRequest(
  language: PlanRequest['profile']['language'] = demo.language as PlanRequest['profile']['language'],
): PlanRequest {
  const event = (e: (typeof demo.events)[number]): HouseholdEvent => ({
    id: e.id,
    kind: e.kind as HouseholdEvent['kind'],
    activity: e.activity as HouseholdEvent['activity'],
    mode: e.mode as HouseholdEvent['mode'],
  });
  return {
    profile: {
      locality: demo.locality,
      language,
      fixed: demo.events.filter((e) => e.fixed).map(event),
      flexible: demo.events.filter((e) => !e.fixed).map(event),
      room: demo.room as PlanRequest['profile']['room'],
      budget: demo.budget as PlanRequest['profile']['budget'],
      adult_managed: demo.adult_managed,
      risk_group: demo.risk_group as PlanRequest['profile']['risk_group'],
      current_fuel: demo.current_fuel as PlanRequest['profile']['current_fuel'],
      ventilation: demo.ventilation as PlanRequest['profile']['ventilation'],
      safety: demo.safety as SafetyFlagsBody,
      reason: demo.reason as PlanRequest['profile']['reason'],
      revision: 0,
    },
    inputs: {
      event_windows: demo.events.map((e) => ({ event: e.id, start: e.start, duration_min: e.duration_min })),
      allowed_span: demo.allowed_span,
      constraint: null,
      trip: {
        ...demo.trip,
        km: [demo.trip.km[0]!, demo.trip.km[1]!],
        detour_km: [demo.trip.detour_km[0]!, demo.trip.detour_km[1]!],
      } as PlanRequest['inputs']['trip'],
      meal: demo.meal,
      room: { ...demo.room_dims, evidence: 'simulated' },
      action_confirmed: false,
      origin: 'example',
    },
    context: {
      mode: 'archive',
      locality: demo.locality,
      as_of: demo.archive_date,
      scenario_version: demo.version,
      language,
    },
  };
}

/**
 * A blank household: nothing chosen. Unanswered questions hold a neutral placeholder that is
 * never sent (planning waits until `answered` is complete) and never shown as selected. The
 * recorded day is the archive date the build ships, not a household value.
 */
export function blankRequest(language: PlanRequest['profile']['language'] = 'en'): PlanRequest {
  return {
    profile: {
      locality: '',
      language,
      fixed: [],
      flexible: [],
      room: 'unknown',
      budget: 'unknown',
      adult_managed: false,
      risk_group: 'unknown',
      current_fuel: 'unknown',
      ventilation: 'unknown',
      safety: {
        burning_now: 'unknown',
        suspected_co: false,
        severe_breathlessness: false,
        chest_pain: 'none',
        blue_lips: false,
        child_distress: false,
        child_fast_at_rest: false,
        new_breathlessness: false,
      },
      reason: 'unknown',
      revision: 0,
    },
    inputs: {
      event_windows: [],
      allowed_span: null,
      constraint: null,
      trip: null,
      meal: null,
      room: null,
      action_confirmed: false,
      origin: 'user',
    },
    context: { mode: 'archive', locality: '', as_of: demo.archive_date, scenario_version: 'household-entry', language },
  };
}

/** Initial state: no household yet, nothing selected, nothing computed. */
export function initialState(): AppState {
  return {
    household: 'none',
    answered: NOT_ANSWERED,
    ready: false,
    request: blankRequest(),
    consent: { adult_managed: false, allow_remote: false },
    plan: null,
    explain: null,
    notice: null,
    pinned: [],
    safety: null,
    generation: 0,
  };
}

/**
 * True when every required question has an explicit answer. The ventilation question is only
 * asked (and only required) when something may be burning indoors.
 */
export function allAnswered(answered: Answered, burning: SafetyFlagsBody['burning_now']): boolean {
  return answered.locality && answered.burning && (burning === 'none' || answered.ventilation);
}

/** One household event as the Events step edits it (empty until typed). */
export interface EventDraft {
  start: string;
  duration: string;
}

/** The errand and pickup the setup asks about. */
export interface DayDraft {
  errand: EventDraft & { from: string; to: string; strenuous: boolean; mode: HouseholdEvent['mode'] | '' };
  pickup: EventDraft;
}

/** An empty Events step. */
export function blankDay(): DayDraft {
  return { errand: { start: '', duration: '', from: '', to: '', strenuous: false, mode: '' }, pickup: { start: '', duration: '' } };
}

/** State transitions. */
export type Action =
  | { type: 'plan'; plan: Plan; generation: number }
  | { type: 'explain'; result: AIResult | null; generation: number }
  | { type: 'notice'; result: AIResult | null; generation: number }
  | { type: 'pin'; action: PinnableAction }
  | { type: 'constraint'; after: string | null }
  | { type: 'trip_runs'; runs: boolean }
  | { type: 'room'; room: { length_m: string; width_m: string; height_m: string } }
  | { type: 'profile'; changes: Partial<PlanRequest['profile']>; answered?: (keyof Answered)[] }
  | { type: 'day'; day: DayDraft }
  | { type: 'consent'; consent: Consent }
  | { type: 'safety'; result: SafetyResult }
  | { type: 'leave_safety' }
  | { type: 'example' }
  | { type: 'enter_details' }
  | { type: 'ready' }
  | { type: 'reset' };

function bump(state: AppState, request: PlanRequest): AppState {
  const profile = { ...request.profile, revision: state.request.profile.revision + 1 };
  return {
    ...state,
    request: { ...request, profile },
    plan: null,
    explain: null,
    generation: state.generation + 1,
  };
}

/** Turn the Events step into profile events, windows and the allowed span. */
function applyDay(request: PlanRequest, day: DayDraft): PlanRequest {
  const minutes = (raw: string) => Number.parseInt(raw, 10);
  const hasErrand = day.errand.start !== '' && day.errand.duration !== '';
  const hasPickup = day.pickup.start !== '' && day.pickup.duration !== '';
  const errand: HouseholdEvent = {
    id: 'errand',
    kind: 'errand',
    activity: day.errand.strenuous ? 'strenuous' : 'walk',
    mode: day.errand.mode === '' ? 'unknown' : day.errand.mode,
  };
  const pickup: HouseholdEvent = { id: 'pickup', kind: 'pickup', activity: 'walk', mode: 'unknown' };
  const windows = [
    ...(hasPickup ? [{ event: 'pickup', start: day.pickup.start, duration_min: minutes(day.pickup.duration) }] : []),
    ...(hasErrand ? [{ event: 'errand', start: day.errand.start, duration_min: minutes(day.errand.duration) }] : []),
  ];
  const span =
    hasErrand && day.errand.from !== '' && day.errand.to !== '' ? { event: 'errand', start: day.errand.from, end: day.errand.to } : null;
  return {
    ...request,
    profile: { ...request.profile, fixed: hasPickup ? [pickup] : [], flexible: hasErrand ? [errand] : [] },
    inputs: { ...request.inputs, event_windows: windows, allowed_span: span },
  };
}

/** Pure reducer. Every household change bumps the revision and drops stale results. */
export function reducer(state: AppState, action: Action): AppState {
  const { request } = state;
  switch (action.type) {
    case 'plan':
      return action.generation === state.generation ? { ...state, plan: action.plan } : state;
    case 'explain':
      return action.generation === state.generation ? { ...state, explain: action.result } : state;
    case 'notice':
      return action.generation === state.generation ? { ...state, notice: action.result } : state;
    case 'pin': {
      if (state.pinned.includes(action.action)) return state;
      const pinned = [...state.pinned, action.action];
      if (action.action !== 'errand') return { ...state, pinned };
      const moving = request.profile.flexible.filter((e) => e.id === 'errand');
      const profile = {
        ...request.profile,
        fixed: [...request.profile.fixed, ...moving],
        flexible: request.profile.flexible.filter((e) => e.id !== 'errand'),
      };
      return { ...bump(state, { ...request, profile }), pinned };
    }
    case 'constraint':
      return bump(state, {
        ...request,
        inputs: { ...request.inputs, constraint: action.after ? { kind: 'not_before', time: action.after } : null },
      });
    case 'trip_runs':
      return request.inputs.trip === null
        ? state
        : bump(state, { ...request, inputs: { ...request.inputs, trip: { ...request.inputs.trip, original_runs: action.runs } } });
    case 'room':
      // Typed by the person using the app, so it is their entry even on the example household.
      return bump(state, { ...request, inputs: { ...request.inputs, room: { ...action.room, evidence: 'user-reported' } } });
    case 'profile': {
      const profile = { ...request.profile, ...action.changes };
      const context = { ...request.context, language: profile.language, locality: profile.locality };
      const answered = { ...state.answered };
      for (const key of action.answered ?? []) answered[key] = true;
      const household = state.household === 'none' && action.answered ? 'user' : state.household;
      return { ...bump(state, { ...request, profile, context }), answered, household };
    }
    case 'day':
      return { ...bump(state, applyDay(request, action.day)), household: state.household === 'none' ? 'user' : state.household };
    case 'consent':
      return { ...state, consent: action.consent, explain: null };
    case 'safety': {
      const safety = combine(state.safety, action.result);
      return safety.state === 'clear' ? { ...state, safety } : { ...state, safety, plan: null, explain: null, notice: null };
    }
    case 'leave_safety': {
      // Only after an explicit "Yes, the fire is out and everyone is safe outside".
      const flags = request.profile.safety;
      const safety = isCombustion(flags.burning_now) ? { ...flags, burning_now: 'none' as const } : flags;
      return { ...bump(state, { ...request, profile: { ...request.profile, safety } }), safety: null };
    }
    case 'example':
      return {
        ...initialState(),
        household: 'example',
        answered: ALL_ANSWERED,
        ready: true,
        // The example keeps the language the family already chose.
        request: demoRequest(request.profile.language),
        consent: state.consent,
        safety: keepActive(state.safety),
        generation: state.generation + 1,
      };
    case 'enter_details':
      return {
        ...initialState(),
        household: 'user',
        request: blankRequest(request.profile.language),
        consent: state.consent,
        safety: keepActive(state.safety),
        generation: state.generation + 1,
      };
    case 'ready':
      return allAnswered(state.answered, request.profile.safety.burning_now) ? { ...state, ready: true } : state;
    case 'reset':
      return { ...initialState(), safety: keepActive(state.safety), generation: state.generation + 1 };
  }
}

/** Routes (hash fragments). */
export type Route = 'profile' | 'today' | 'ask' | 'rwa' | 'help' | 'sources';

/** Props every screen receives. */
export interface ScreenProps {
  state: AppState;
  dispatch: (action: Action) => void;
  navigate: (route: Route) => void;
}
