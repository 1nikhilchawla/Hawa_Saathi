/**
 * In-memory household state. Nothing private is persisted: reset or reload clears it, and the
 * service worker never caches profile or AI bodies.
 */
import demo from '../../data/demo.json';
import type { AIResult, Consent, HouseholdEvent, Plan, PlanRequest, SafetyFlagsBody } from './api';
import type { SafetyResult } from './safety';

/** Actions the family can mark with "I can't change this". */
export type PinnableAction = 'errand' | 'commute' | 'cooking';

/** Whole-app state. */
export interface AppState {
  request: PlanRequest;
  consent: Consent;
  plan: Plan | null;
  explain: AIResult | null;
  notice: AIResult | null;
  pinned: PinnableAction[];
  safety: SafetyResult | null;
  generation: number;
}

/** Build the demo household request from `data/demo.json` (inputs only). */
export function demoRequest(): PlanRequest {
  const event = (e: (typeof demo.events)[number]): HouseholdEvent => ({
    id: e.id,
    kind: e.kind as HouseholdEvent['kind'],
    activity: e.activity as HouseholdEvent['activity'],
  });
  return {
    profile: {
      locality: demo.locality,
      language: demo.language as PlanRequest['profile']['language'],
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
      room: demo.room_dims,
      action_confirmed: false,
    },
    context: {
      mode: 'archive',
      locality: demo.locality,
      as_of: demo.archive_date,
      scenario_version: demo.version,
      language: demo.language as PlanRequest['context']['language'],
    },
  };
}

/** Initial state: demo household, no consent, nothing computed yet. */
export function initialState(): AppState {
  return {
    request: demoRequest(),
    consent: { adult_managed: false, allow_remote: false },
    plan: null,
    explain: null,
    notice: null,
    pinned: [],
    safety: null,
    generation: 0,
  };
}

/** State transitions. */
export type Action =
  | { type: 'plan'; plan: Plan; generation: number }
  | { type: 'explain'; result: AIResult | null }
  | { type: 'notice'; result: AIResult | null }
  | { type: 'pin'; action: PinnableAction }
  | { type: 'constraint'; after: string | null }
  | { type: 'trip_runs'; runs: boolean }
  | { type: 'room'; room: PlanRequest['inputs']['room'] }
  | { type: 'profile'; changes: Partial<PlanRequest['profile']> }
  | { type: 'times'; event: string; start: string }
  | { type: 'consent'; consent: Consent }
  | { type: 'safety'; result: SafetyResult }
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

/** Pure reducer. Every household change bumps the revision and drops stale results. */
export function reducer(state: AppState, action: Action): AppState {
  const { request } = state;
  switch (action.type) {
    case 'plan':
      return action.generation === state.generation ? { ...state, plan: action.plan } : state;
    case 'explain':
      return { ...state, explain: action.result };
    case 'notice':
      return { ...state, notice: action.result };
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
      return bump(state, { ...request, inputs: { ...request.inputs, room: action.room } });
    case 'profile': {
      const profile = { ...request.profile, ...action.changes };
      const context = { ...request.context, language: profile.language, locality: profile.locality };
      return bump(state, { ...request, profile, context });
    }
    case 'times':
      return bump(state, {
        ...request,
        inputs: {
          ...request.inputs,
          event_windows: request.inputs.event_windows.map((w) => (w.event === action.event ? { ...w, start: action.start } : w)),
        },
      });
    case 'consent':
      return { ...state, consent: action.consent, explain: null };
    case 'safety':
      return action.result.state === 'clear'
        ? { ...state, safety: action.result }
        : { ...state, safety: action.result, plan: null, explain: null, notice: null };
    case 'reset':
      return { ...initialState(), generation: state.generation + 1 };
  }
}

/** Routes (hash fragments). */
export type Route = 'profile' | 'today' | 'ask' | 'rwa' | 'help';

/** Props every screen receives. */
export interface ScreenProps {
  state: AppState;
  dispatch: (action: Action) => void;
  navigate: (route: Route) => void;
}
