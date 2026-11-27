/**
 * Typed client for the same-origin API. The browser never computes a displayed number: every
 * value it shows arrives as a server-rendered slot (display text + unit + source + label).
 */

export type EvidenceKind = 'archived observation' | 'forecast' | 'user-reported' | 'study-based scenario' | 'simulated';

/** A server-rendered value. */
export interface Slot {
  id: string;
  value: string;
  unit: string;
  format: 'decimal' | 'range' | 'dial' | 'time' | 'date' | 'count';
  precision: number | null;
  display: string;
  direction: 'less' | 'more' | 'same' | 'none';
  period: string | null;
  source_id: string;
  year: number;
  evidence_kind: EvidenceKind;
  input_ids: string[];
  uncertainty: string;
}

/** A calculator receipt. */
export interface Receipt {
  metric: string;
  state: 'estimated' | 'known_zero' | 'unknown' | 'blocked';
  unit: string;
  boundary: string;
  period: string | null;
  baseline_slot: Slot | null;
  alternative_slot: Slot | null;
  delta_slot: Slot | null;
  low_slot: Slot | null;
  high_slot: Slot | null;
  range_kind: string | null;
  reason_id: string;
  source_ids: string[];
  input_ids: string[];
  calc_version: string;
  evidence_kind: EvidenceKind;
}

/** One searched window. */
export interface WindowScore {
  start: string;
  end: string;
  label: string;
  contact: string;
}

/** Window search result. */
export interface Ranking {
  state: 'ranked' | 'no_clear_comparison' | 'fixed' | 'withheld' | 'no_eligible';
  event_id: string;
  reason_id: string;
  baseline: WindowScore | null;
  best: WindowScore | null;
  candidates: WindowScore[];
  not_compared: { start: string; end: string; label: string; reason: string }[];
}

/** Resolved legal order state. */
export interface OrderState {
  status: 'stage_active' | 'stage_revoked' | 'transition_unverified' | 'out_of_scope' | 'no_record';
  stage: string | null;
  continuing_stages: string[];
  order_ids: string[];
  scoped_rule_ids: string[];
  as_of: string;
  last_verified: string | null;
  verified_recently: boolean;
  signed_url: string | null;
  slots: Slot[];
}

/** Safety gate outcome (server shape). */
export interface ServerSafety {
  state: 'clear' | 'clarify' | 'urgent' | 'emergency';
  kinds: string[];
  template_ids: string[];
  question_id: string | null;
  medicine: boolean;
  matched: string[];
}

/** Deterministic plan. */
export interface Plan {
  version: string;
  context: Context;
  matched_station: { id: string; name: string; distance_km: string; source_id: string } | null;
  station_state: 'matched' | 'distant' | 'unmapped';
  safety: ServerSafety['state'];
  safety_result: ServerSafety;
  action_ids: string[];
  fixed_events: string[];
  ranking: Ranking | null;
  receipts: Receipt[];
  slots: Slot[];
  source_ids: string[];
  free_action_id: string | null;
  order: OrderState | null;
  generation_mode: 'template';
  revision: number;
  series: SeriesPoint[];
  series_source_id: string | null;
  series_evidence: EvidenceKind | null;
  markers: Markers | null;
}

/** One hour of the chart series from the server (published value or gap). */
export interface SeriesPoint {
  start: string;
  end: string;
  label: string;
  value: string | null;
  status: 'reported' | 'missing';
}

/** A window drawn on the chart. */
export interface WindowMark {
  start: string;
  end: string;
  label: string;
}

/** Chart annotations computed on the server. */
export interface Markers {
  baseline_window: WindowMark | null;
  best_window: WindowMark | null;
  allowed_span: WindowMark | null;
  fixed_events: { label_id: string; at: string; label: string }[];
  axis_ticks: string[];
}

/** A rendered AI or template line. */
export interface RenderedLine {
  text: string;
  lang: 'en' | 'hi' | 'pa';
  slot_ids: string[];
  source_ids: string[];
}

/** Envelope from every /v1/ai/* endpoint. */
export interface AIResult {
  task: 'profile' | 'explain' | 'ask' | 'notice';
  mode: 'model' | 'template' | 'abstained' | 'blocked';
  reason: string | null;
  candidate_ids: string[];
  rendered: RenderedLine[];
  citations: string[];
  request_id: string;
  proposal: Record<string, string | string[]> | null;
  slots: Slot[];
}

/** A citable source record. */
export interface Source {
  id: string;
  publisher: string;
  year: number;
  url: string;
  locator: string;
  retrieved_on: string | null;
  jurisdiction: string;
  sha256?: string | null;
}

export type EventKind = 'pickup' | 'errand' | 'shift' | 'meal';

/** Household event. */
/** How the family travels for an event; `unknown` until they say. */
export type TravelMode = 'walk' | 'cycle' | 'auto' | 'bus' | 'car' | 'shared' | 'unknown';

export interface HouseholdEvent {
  id: string;
  kind: EventKind;
  activity: 'walk' | 'strenuous';
  mode: TravelMode;
}

/** Structured safety answers. */
export interface SafetyFlagsBody {
  burning_now: 'none' | 'charcoal' | 'biomass' | 'gas_heater' | 'kerosene' | 'unknown';
  suspected_co: boolean;
  severe_breathlessness: boolean;
  chest_pain: 'none' | 'new_or_concerning' | 'other';
  blue_lips: boolean;
  child_distress: boolean;
  child_fast_at_rest: boolean;
  new_breathlessness: boolean;
}

/** Confirmed household profile. */
export interface Profile {
  locality: string;
  language: 'en' | 'hi' | 'pa';
  fixed: HouseholdEvent[];
  flexible: HouseholdEvent[];
  room: 'single' | 'multiple' | 'unknown';
  budget: 'zero' | 'flexible' | 'unknown';
  adult_managed: boolean;
  risk_group: 'general' | 'vulnerable' | 'unknown';
  current_fuel: 'lpg' | 'solid' | 'mixed' | 'electric' | 'unknown';
  ventilation: 'open' | 'closed' | 'unknown';
  safety: SafetyFlagsBody;
  reason: 'school' | 'work' | 'money' | 'housing' | 'time' | 'other' | 'unknown';
  revision: number;
}

/** Plan inputs (decimals as strings). */
export interface Inputs {
  event_windows: { event: string; start: string; duration_min: number }[];
  allowed_span: { event: string; start: string; end: string } | null;
  constraint: { kind: 'not_before' | 'not_after'; time: string } | null;
  trip: {
    event_id: string;
    vehicle: 'car' | 'two_wheeler' | 'auto' | 'bus';
    bs: 'BS-IV' | 'BS-VI';
    fuel: 'diesel' | 'petrol' | 'cng';
    original_runs: boolean;
    km: [string, string];
    detour_km: [string, string];
    km_evidence: 'user-reported' | 'simulated';
  } | null;
  meal: {
    equivalent: boolean;
    before: { fuel: string; stove: string; kg: string }[];
    after: { fuel: string; stove: string; kg: string }[];
  } | null;
  room: { length_m: string; width_m: string; height_m: string; evidence: 'user-reported' | 'simulated' } | null;
  action_confirmed: boolean;
  /** Whose numbers these are: the family's own entries or the example household. */
  origin: 'example' | 'user';
}

/** Plan context. */
export interface Context {
  mode: 'archive' | 'latest';
  locality: string;
  as_of: string;
  scenario_version: string;
  language: 'en' | 'hi' | 'pa';
}

/** Body of POST /v1/plan. */
export interface PlanRequest {
  profile: Profile;
  inputs: Inputs;
  context: Context;
}

/** Explicit consent for remote AI. */
export interface Consent {
  adult_managed: boolean;
  allow_remote: boolean;
}

/** Error from the API. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly messageId: string,
  ) {
    super(messageId);
  }
}

async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(path, { credentials: 'same-origin', ...init });
  if (!response.ok) {
    let messageId = 'error.http';
    try {
      const body = (await response.json()) as { message_id?: string };
      messageId = body.message_id ?? messageId;
    } catch {
      messageId = 'error.http';
    }
    throw new ApiError(response.status, messageId);
  }
  if (response.status === 204) return undefined as T;
  return (await response.json()) as T;
}

let started: Promise<void> | null = null;

/**
 * Start this page load's server partition once: a reload has fresh in-memory state, so the
 * previous revision counter and private AI cache entries are cleared before the first POST.
 */
export function startSession(): Promise<void> {
  started ??= call<void>('/v1/session/reset', { method: 'POST' }).catch(() => undefined);
  return started;
}

async function post<T>(path: string, body: unknown, signal?: AbortSignal): Promise<T> {
  await startSession();
  return call<T>(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal: signal ?? null,
  });
}

/** GET the public reference plan (cached by the service worker for offline return). */
export function fetchReplay(signal?: AbortSignal): Promise<Plan> {
  return call<Plan>('/v1/replay', { signal: signal ?? null });
}

/** POST a plan request; the server recomputes everything. */
export function fetchPlan(request: PlanRequest, signal?: AbortSignal): Promise<Plan> {
  return post<Plan>('/v1/plan', request, signal);
}

/** GET one source record. */
export function fetchSource(id: string): Promise<Source> {
  return call<Source>(`/v1/sources/${encodeURIComponent(id)}`);
}

/** POST an AI task body. */
export async function fetchAI(task: 'profile' | 'explain' | 'ask' | 'notice', body: unknown, signal?: AbortSignal): Promise<AIResult> {
  try {
    return await post<AIResult>(`/v1/ai/${task}`, body, signal);
  } finally {
    window.dispatchEvent(new Event(AI_RESPONSE_EVENT));
  }
}

/** Erase this session's private server state. */
export function resetSession(): Promise<void> {
  return call<void>('/v1/session/reset', { method: 'POST' });
}

/** One archive hour row from /v1/conditions. */
export interface HourRow {
  quality: 'reported' | 'missing' | 'partial' | 'suspect';
  slot: Slot;
}

/** The station hero: the newest available reading and how it was obtained. */
export interface Hero {
  status: 'recorded' | 'live' | 'unavailable';
  recorded_on: string | null;
  /** Archive mode: the recorded hour shown ("09:00–10:00"), chosen by the time of day (U-6). */
  hour?: string | null;
  age: string | null;
  slot: Slot | null;
}

/** The regional model card: never a station reading, ranks only when every QA rule passes. */
export interface Regional {
  state: 'available' | 'unavailable';
  reason: string | null;
  label: string;
  attribution: string;
  source_id: string;
  evidence_kind: 'forecast';
  rank_eligible: boolean;
  rank_reason: string | null;
  current: Slot | null;
  hours: Slot[];
}

/** GET /v1/conditions: greeting, station hero, regional model, order and warnings. */
export interface Conditions {
  mode: 'archive' | 'latest';
  locality: string;
  greeting: 'morning' | 'afternoon' | 'evening';
  station_state: 'matched' | 'distant' | 'unmapped';
  station: string | null;
  station_distance: Slot | null;
  live_feed: boolean;
  evidence_kind?: string;
  hours?: HourRow[];
  hero: Hero | null;
  regional: Regional;
  warnings: string[];
  sources: string[];
}

/** GET /v1/status: whether model wording is on. Names only, never a key. */
export interface Status {
  providerEnabled: boolean;
  provider: string;
  model: string;
  mode: 'model' | 'template';
  liveStation: boolean;
  /** How the most recent real provider call ended (G-3); null until one has run. */
  lastProvider?: { outcome: 'ok' | 'http_error' | 'timeout' | 'validation_fallback'; reason: string | null; at: string } | null;
}

/** Fired after every AI response so the status chip can show the latest provider outcome. */
export const AI_RESPONSE_EVENT = 'hawa:ai-response';

/** Fetch the AI and live-data status. */
export function fetchStatus(signal?: AbortSignal): Promise<Status> {
  return call<Status>('/v1/status', { signal: signal ?? null });
}

/** GET /v1/sources: every source, the archive provenance and the locality coordinates record. */
export interface SourceList {
  sources: Source[];
  archive: {
    source_id: string;
    monitoring_authority: string;
    distributor: string;
    credit_as_downloaded: string;
    source_url: string;
    retrieved_on_ist: string;
    archive_date_local: string;
    station_column_exact: string;
    slots: number;
    reported: number;
    missing: [string, string][];
    raw: { path: string; bytes: number; sha256: string };
    derived: { path: string; bytes: number; sha256: string };
  };
  /** Missing archive hours as display text, e.g. "HH:MM–HH:MM IST, date". */
  archive_missing: string[];
  localities: {
    items: { id: string; label_en: string; label_hi: string }[];
    coordinates: { publisher: string; retrieved_on: string; raw: Record<string, { path: string; bytes: number; sha256: string }> };
  };
}

/** Fetch the full source list. */
export function fetchSources(signal?: AbortSignal): Promise<SourceList> {
  return call<SourceList>('/v1/sources', { signal: signal ?? null });
}

/** Fetch observation, order and freshness context for a locality. */
export function fetchConditions(locality: string, mode: 'archive' | 'latest', asOf: string, signal?: AbortSignal): Promise<Conditions> {
  const query = new URLSearchParams({ locality, mode, as_of: asOf });
  return call<Conditions>(`/v1/conditions?${query.toString()}`, { signal: signal ?? null });
}
