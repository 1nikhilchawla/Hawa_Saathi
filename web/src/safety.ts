/**
 * Browser mirror of `app/safety/gate.py`. Both runtimes load `data/safety.json` (concepts, rules,
 * questions, help copy, vectors) and must route every shared vector identically (S01). The gate
 * runs immediately on the client, before any request, so Help works offline and with AI declined.
 */
import doc from '../../data/safety.json';
import constants from '../../config/constants.json';

export type SafetyState = 'clear' | 'clarify' | 'urgent' | 'emergency';
export type Ventilation = 'open' | 'closed' | 'unknown';
export type Burning = 'none' | 'charcoal' | 'biomass' | 'gas_heater' | 'kerosene' | 'unknown';

/** Structured safety answers; explicit positives always win. */
export interface SafetyFlags {
  burning_now: Burning;
  suspected_co: boolean;
  severe_breathlessness: boolean;
  chest_pain: 'none' | 'new_or_concerning' | 'other';
  blue_lips: boolean;
  child_distress: boolean;
  child_fast_at_rest: boolean;
  new_breathlessness: boolean;
}

/** Outcome of the gate, mirroring the Python `SafetyResult`. */
export interface SafetyResult {
  state: SafetyState;
  kinds: string[];
  templateIds: string[];
  questionId: string | null;
  medicine: boolean;
  matched: string[];
}

/** One rendered help instruction in English and Hindi. */
export interface HelpLine {
  templateId: string;
  severity: string;
  en: string;
  hi: string;
  sourceIds: string[];
  reviewStatus: string;
}

type Span = [number, number];
type Status = 'negated' | 'past' | 'active' | 'present';
interface Variant {
  tokens: string[];
  prefix: boolean;
}
interface Mention {
  span: Span;
  status: Status;
}
interface RawRule {
  id: string;
  match: string[][];
  state: SafetyState;
  kinds: string[];
  question?: string;
  past_question?: string;
  unless?: string[];
  overlap_unless?: string[];
  past_ok?: string[];
  window?: number;
}
interface Rule {
  match: string[][];
  state: SafetyState;
  kinds: string[];
  question: string | null;
  pastQuestion: string | null;
  unless: string[];
  overlapUnless: string[];
  pastOk: string[];
  window: number;
}

const SEVERITY: Record<SafetyState, number> = { clear: 0, clarify: 1, urgent: 2, emergency: 3 };
const KIND_ORDER = ['fire', 'gas_leak', 'co', 'unconscious', 'severe', 'child_fast', 'urgent_breath'];
const QUESTION_ORDER = ['q_co_symptom', 'q_burning_now', 'q_ventilation', 'q_heater_vent', 'q_symptoms'];
/** Context concepts qualify other mentions and are never negated themselves. */
const CONTEXT = ['NEGATION', 'PAST', 'ACTIVE'];
/** Sub-concepts of the combustion decision table, and the heater phrases a bare "heater" sits in. */
const HAZARDS = ['CHARCOAL', 'BIOMASS', 'KEROSENE', 'GAS_HEATER', 'HEATER'];
const FUEL_HEATERS = ['KEROSENE', 'GAS_HEATER'];
const COLLAPSE = /([a-z])\1+/g;
const WILDCARD = '*';
const STRIP = doc.strip_chars as string[];
const SPACE = doc.space_chars as string[];
const FOLD = doc.fold as Record<string, string>;
const WINDOWS = doc.windows as { negation: number; past: number; active: number; rule: number };

/** NFKC, lowercase, fold, strip and space rules, split, then collapse repeated letters. */
function rawNormalise(text: string): string[] {
  let out = text.normalize('NFKC').toLowerCase();
  for (const [source, target] of Object.entries(FOLD)) out = out.split(source).join(target);
  for (const ch of STRIP) out = out.split(ch).join('');
  for (const ch of SPACE) out = out.split(ch).join(' ');
  return out
    .split(/\s+/u)
    .filter((t) => t.length > 0)
    .map((t) => t.replace(COLLAPSE, '$1'));
}

/** Normalise one concept spelling; a trailing `*` makes its last token a stem. */
function toVariant(raw: string): Variant {
  const prefix = raw.endsWith(WILDCARD);
  return { tokens: rawNormalise(prefix ? raw.replace(/\*+$/u, '') : raw), prefix };
}

const CONCEPTS: Record<string, Variant[]> = Object.fromEntries(
  Object.entries(doc.concepts as Record<string, string[]>).map(([name, variants]) => [name, variants.map(toVariant)]),
);
const GROUPS = doc.groups as Record<string, string[]>;
const RULES: Rule[] = (doc.rules as RawRule[]).map((r) => ({
  match: r.match,
  state: r.state,
  kinds: r.kinds,
  question: r.question ?? null,
  pastQuestion: r.past_question ?? null,
  unless: r.unless ?? [],
  overlapUnless: r.overlap_unless ?? [],
  pastOk: r.past_ok ?? [],
  window: r.window ?? WINDOWS.rule,
}));

/** Return the token list used for matching (identical to the Python gate). */
export function normalise(text: string): string[] {
  return rawNormalise(text);
}

/** Spans where a variant occurs as a contiguous token sequence. */
function variantSpans(tokens: string[], variant: Variant): Span[] {
  const width = variant.tokens.length;
  const spans: Span[] = [];
  for (let start = 0; start + width <= tokens.length; start++) {
    let ok = true;
    for (let i = 0; i < width && ok; i++) {
      const token = tokens[start + i]!;
      const want = variant.tokens[i]!;
      ok = variant.prefix && i === width - 1 ? token.startsWith(want) : token === want;
    }
    if (ok) spans.push([start, start + width]);
  }
  return spans;
}

/** Sort spans and drop duplicates (same order as Python's sorted set of tuples). */
function uniqueSpans(spans: Span[]): Span[] {
  const seen = new Set<string>();
  return spans
    .filter((s) => {
      const key = `${s[0]}:${s[1]}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .sort((a, b) => a[0] - b[0] || a[1] - b[1]);
}

/** Token distance between two spans; 0 when they overlap, 1 when adjacent. */
function distance(a: Span, b: Span): number {
  if (a[1] <= b[0]) return b[0] - a[1] + 1;
  if (b[1] <= a[0]) return a[0] - b[1] + 1;
  return 0;
}

/** True if any span in `others` (not overlapping `span`) lies within `window` tokens. */
function near(span: Span, others: Span[], window: number): boolean {
  return others.some((o) => {
    const d = distance(span, o);
    return d > 0 && d <= window;
  });
}

const sameSpan = (a: Span, b: Span) => a[0] === b[0] && a[1] === b[1];

/** Spans negated by the nearest negation word (ties go to the concept before it). */
function negatedSpans(spans: Record<string, Span[]>): Span[] {
  const candidates = uniqueSpans(
    Object.entries(spans)
      .filter(([name]) => !CONTEXT.includes(name))
      .flatMap(([, found]) => found),
  );
  const negated: Span[] = [];
  for (const neg of spans.NEGATION ?? []) {
    // "nahi" inside "saans nahi aa rahi" or "bol nahi pa" belongs to that concept.
    if (candidates.some((c) => c[0] <= neg[0] && neg[1] <= c[1])) continue;
    const near = candidates
      .map((c) => ({ d: distance(neg, c), after: c[1] <= neg[0] ? 0 : 1, c }))
      .filter((n) => n.d > 0 && n.d <= WINDOWS.negation)
      .sort((x, y) => x.d - y.d || x.after - y.after || x.c[0] - y.c[0] || x.c[1] - y.c[1]);
    if (near.length > 0) negated.push(near[0]!.c);
  }
  return negated;
}

/** Classify one mention as negated, past, active or present. */
function status(span: Span, spans: Record<string, Span[]>, negated: Span[]): Status {
  if (negated.some((n) => sameSpan(n, span))) return 'negated';
  const pasts = spans.PAST ?? [];
  const actives = (spans.ACTIVE ?? []).filter((a) => {
    const d = distance(span, a);
    return d > 0 && d <= WINDOWS.active;
  });
  if (near(span, pasts, WINDOWS.past) || actives.some((a) => near(a, pasts, WINDOWS.past))) return 'past';
  return actives.length > 0 ? 'active' : 'present';
}

/** Classified mentions of every concept and group in the text. */
function mentions(tokens: string[]): Record<string, Mention[]> {
  const spans: Record<string, Span[]> = {};
  for (const [name, variants] of Object.entries(CONCEPTS)) {
    spans[name] = uniqueSpans(variants.flatMap((v) => variantSpans(tokens, v)));
  }
  const negated = negatedSpans(spans);
  const out: Record<string, Mention[]> = {};
  for (const [name, found] of Object.entries(spans)) {
    out[name] = found.map((s) => ({ span: s, status: status(s, spans, negated) }));
  }
  for (const [group, members] of Object.entries(GROUPS)) {
    const found = uniqueSpans(members.flatMap((m) => spans[m] ?? []));
    out[group] = found.map((s) => ({ span: s, status: status(s, spans, negated) }));
  }
  return out;
}

/** Smallest token distance from a mention to any already chosen mention. */
const gap = (m: Mention, chosen: Mention[]) => Math.min(...chosen.map((c) => distance(m.span, c.span)));

/** True when an exclusion is within the rule window, or an overlap exclusion covers a mention. */
function excluded(rule: Rule, chosen: Mention[], found: Record<string, Mention[]>): boolean {
  for (const name of rule.unless) {
    if ((found[name] ?? []).some((m) => m.status !== 'negated' && gap(m, chosen) <= rule.window)) return true;
  }
  return rule.overlapUnless.some((name) => (found[name] ?? []).some((m) => gap(m, chosen) === 0));
}

/** Best status of one concept combination: "present" (current), "past" or null. */
function matchAlternative(rule: Rule, alternative: string[], found: Record<string, Mention[]>): Status | null {
  const [first, ...rest] = alternative;
  let seenPast = false;
  for (const anchor of found[first!] ?? []) {
    if (anchor.status === 'negated') continue;
    const chosen: Mention[] = [anchor];
    let complete = true;
    for (const name of rest) {
      const options = (found[name] ?? []).filter((m) => m.status !== 'negated' && gap(m, chosen) <= rule.window);
      if (options.length === 0) {
        complete = false;
        break;
      }
      const rank = (m: Mention): [number, number, number, number] => [m.status === 'past' ? 1 : 0, gap(m, chosen), m.span[0], m.span[1]];
      options.sort((a, b) => {
        const x = rank(a);
        const y = rank(b);
        return x[0] - y[0] || x[1] - y[1] || x[2] - y[2] || x[3] - y[3];
      });
      chosen.push(options[0]!);
    }
    if (!complete || excluded(rule, chosen, found)) continue;
    const relevant = chosen.filter((_, i) => !rule.pastOk.includes(alternative[i]!));
    if (relevant.length > 0 && relevant.every((m) => m.status === 'past')) seenPast = true;
    else return 'present';
  }
  return seenPast ? 'past' : null;
}

/** The rule's outcome over all its alternatives: current wins over past. */
function matchRule(rule: Rule, found: Record<string, Mention[]>): Status | null {
  let outcome: Status | null = null;
  for (const alternative of rule.match) {
    const result = matchAlternative(rule, alternative, found);
    if (result === 'present') return 'present';
    if (result === 'past') outcome = 'past';
  }
  return outcome;
}

/** Mutable accumulator while evaluating one input. */
class Findings {
  kinds = new Map<string, SafetyState>();
  questions = new Set<string>();
  state: SafetyState = 'clear';

  /** Escalate to `state` (never lower) and record the template kind at that state. */
  raiseTo(state: SafetyState, kind?: string): void {
    if (SEVERITY[state] > SEVERITY[this.state]) this.state = state;
    if (kind !== undefined && SEVERITY[state] > SEVERITY[this.kinds.get(kind) ?? 'clear']) this.kinds.set(kind, state);
  }

  /** Request one structured clarification. */
  ask(question: string): void {
    this.raiseTo('clarify');
    this.questions.add(question);
  }
}

/** Apply structured answers. Positive flags always escalate. */
function assessFlags(flags: SafetyFlags, ventilation: Ventilation, out: Findings): void {
  const burning = flags.burning_now;
  if (flags.suspected_co || burning === 'charcoal') out.raiseTo('emergency', 'co');
  else if (burning === 'biomass') {
    if (ventilation === 'closed') out.raiseTo('emergency', 'co');
    else if (ventilation === 'unknown') out.ask('q_ventilation');
  } else if (burning === 'gas_heater' || burning === 'kerosene') {
    if (ventilation === 'closed' || ventilation === 'unknown') out.raiseTo('emergency', 'co');
    else out.ask('q_heater_vent');
  } else if (burning === 'unknown') out.ask('q_burning_now');
  if (flags.blue_lips || flags.severe_breathlessness || flags.child_distress || flags.chest_pain === 'new_or_concerning') {
    out.raiseTo('emergency', 'severe');
  }
  if (flags.child_fast_at_rest) out.raiseTo('urgent', 'child_fast');
  if (flags.new_breathlessness || flags.chest_pain === 'other') out.raiseTo('urgent', 'urgent_breath');
}

/** Apply every concept rule: current mentions raise its state, past ones ask a question. */
function assessRules(found: Record<string, Mention[]>, out: Findings): void {
  for (const rule of RULES) {
    const outcome = matchRule(rule, found);
    if (outcome === 'present') {
      if (rule.state === 'clarify' && rule.question !== null) out.ask(rule.question);
      for (const kind of rule.kinds) out.raiseTo(rule.state, kind);
    } else if (outcome === 'past' && rule.pastQuestion !== null) {
      // A past or resolved mention always gets one question (ALIGN-03), never silence.
      out.ask(rule.pastQuestion);
    }
  }
}

/** Apply the decision table to one classified combustion mention. */
function applyMention(category: string, st: Status, vent: Ventilation, confirmedNone: boolean, out: Findings): void {
  if (st === 'past' || (st === 'negated' && !confirmedNone)) {
    out.ask('q_burning_now');
    return;
  }
  if (st === 'negated') return;
  if (st === 'present' && confirmedNone && vent !== 'closed') return;
  if (category === 'CHARCOAL') {
    if (st === 'active' || vent === 'closed') out.raiseTo('emergency', 'co');
    else out.ask('q_burning_now');
  } else if (category === 'BIOMASS') {
    if (vent === 'closed') out.raiseTo('emergency', 'co');
    else if (st === 'active' && vent === 'unknown') out.ask('q_ventilation');
    else if (st === 'present') out.ask('q_burning_now');
  } else if (FUEL_HEATERS.includes(category)) {
    if (vent === 'closed' || (st === 'active' && vent === 'unknown')) out.raiseTo('emergency', 'co');
    else if (st === 'active') out.ask('q_heater_vent');
    else out.ask('q_burning_now');
  } else out.ask('q_burning_now');
}

/** The combustion decision table for bare mentions of a fuel or heater. */
function assessCombustion(found: Record<string, Mention[]>, ventilation: Ventilation, confirmedNone: boolean, out: Findings): void {
  const closed = (found.CLOSED ?? []).some((m) => m.status !== 'negated') || ventilation === 'closed';
  const vent: Ventilation = closed ? 'closed' : ventilation;
  const fuelHeaters = FUEL_HEATERS.flatMap((name) => (found[name] ?? []).map((m) => m.span));
  for (const category of HAZARDS) {
    for (const mention of found[category] ?? []) {
      if (category === 'HEATER' && fuelHeaters.some((s) => distance(mention.span, s) <= 2)) continue;
      applyMention(category, mention.status, vent, confirmedNone, out);
    }
  }
}

/**
 * Route structured flags plus free text to clear, clarify, urgent or emergency.
 * The text is never stored or sent; emergency results carry help template IDs. With `flags`
 * null (no household answers yet) only the text is screened and nothing counts as confirmed none.
 */
export function assessSafety(flags: SafetyFlags | null, text: string, ventilation: Ventilation): SafetyResult {
  const out = new Findings();
  if (flags !== null) assessFlags(flags, ventilation, out);
  const found = mentions(normalise(text));
  const confirmedNone = flags !== null && flags.burning_now === 'none';
  assessRules(found, out);
  assessCombustion(found, ventilation, confirmedNone, out);
  const kinds = KIND_ORDER.filter((k) => out.kinds.get(k) === out.state);
  const questionId = out.state === 'clarify' ? (QUESTION_ORDER.find((q) => out.questions.has(q)) ?? null) : null;
  const matched = Object.keys(found)
    .filter((name) => (found[name] ?? []).length > 0 && !CONTEXT.includes(name))
    .sort();
  return {
    state: out.state,
    kinds,
    templateIds: kinds,
    questionId,
    medicine: (found.MEDICINE ?? []).length > 0,
    matched,
  };
}

/** Where a screen goes after the gate: any emergency, urgent or clarify result opens Help. */
export function routeFor(result: SafetyResult): 'help' | null {
  return result.state === 'clear' ? null : 'help';
}

/** The emergency number, read from the `india_help` slot of the constants registry. */
export function helpNumber(): string {
  return dialString('india_help');
}

/** A dial string from the constants registry (`india_help`, `lpg_help`), never hand-copied. */
function dialString(name: string): string {
  const entry = constants.entries.find((e) => e.name === name);
  if (entry === undefined || typeof entry.value !== 'string') throw new Error(`${name} missing`);
  return entry.value;
}

/** Render help templates in English and Hindi with the number from the registry. */
export function helpLines(templateIds: readonly string[]): HelpLine[] {
  const templates = doc.templates as Record<string, { severity: string; en: string; hi: string; source_ids: string[] }>;
  const review = doc.template_review as Record<string, string>;
  const number = helpNumber();
  const lpg = dialString('lpg_help');
  const fill = (text: string) => text.split('{india_help}').join(number).split('{lpg_help}').join(lpg);
  return templateIds.map((id) => {
    const tpl = templates[id];
    if (tpl === undefined) throw new Error(`unknown help template ${id}`);
    return {
      templateId: id,
      severity: tpl.severity,
      en: fill(tpl.en),
      hi: fill(tpl.hi),
      sourceIds: tpl.source_ids,
      reviewStatus: review[id] ?? doc.review_status,
    };
  });
}

/** Return the structured safety question text for a clarify state. */
export function safetyQuestion(questionId: string): { en: string; hi: string } {
  const questions = doc.questions as Record<string, { en: string; hi: string }>;
  const q = questions[questionId];
  if (q === undefined) throw new Error(`unknown question ${questionId}`);
  return q;
}

/** Shared vectors and defaults, exposed for the cross-runtime test. */
export const sharedVectors = {
  vectors: doc.vectors,
  defaults: doc.vector_defaults,
};
