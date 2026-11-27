/**
 * Browser mirror of `app/safety/gate.py`. Both runtimes load `data/safety.json` and must route
 * every shared vector identically (S01). The gate runs immediately on the client, before any
 * request, so Help works offline and with AI declined.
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

const SEVERITY: Record<SafetyState, number> = { clear: 0, clarify: 1, urgent: 2, emergency: 3 };
const KIND_ORDER = ['fire', 'gas_leak', 'co', 'severe', 'child_fast', 'urgent_breath'];
const EMERGENCY_KINDS = ['fire', 'gas_leak', 'co', 'severe'];
/** Text-only hazards: a present or active mention is an emergency whatever the household said. */
const TEXT_HAZARDS: [string, string[]][] = [
  ['fire', ['fire']],
  ['smoke_filled', ['fire', 'co']],
  ['gas_leak', ['gas_leak']],
];
/** Combustion phrases that contain "fire" but are not a house fire (e.g. "wood fire"). */
const FIRE_OVERLAPS = ['charcoal', 'biomass', 'kerosene', 'gas_heater'];
const PART_SEPARATOR = '+';
const VARIANTS = doc.variants as Record<string, string>;
const QUESTION_ORDER = ['q_burning_now', 'q_ventilation', 'q_heater_vent', 'q_symptoms'];
const HAZARDS = ['charcoal', 'biomass', 'kerosene', 'gas_heater', 'heater', 'co'];

/** Apply NFKC, lowercase, strip and space rules, split, then map spelling variants. */
function rawNormalise(text: string, strip: readonly string[], space: readonly string[]): string[] {
  let out = text.normalize('NFKC').toLowerCase();
  for (const ch of strip) out = out.split(ch).join('');
  for (const ch of space) out = out.split(ch).join(' ');
  return out
    .split(/\s+/u)
    .filter((t) => t.length > 0)
    .map((t) => VARIANTS[t] ?? t);
}

/** Split a normalised phrase on `+` into its parts (one part = contiguous match). */
function phraseParts(tokens: string[]): string[][] {
  const parts: string[][] = [[]];
  for (const word of tokens) {
    if (word === PART_SEPARATOR) parts.push([]);
    else parts[parts.length - 1]!.push(word);
  }
  return parts.filter((part) => part.length > 0);
}

const TERMS: Record<string, string[][][]> = Object.fromEntries(
  Object.entries(doc.terms as Record<string, string[]>).map(([name, phrases]) => [
    name,
    phrases.map((p) => phraseParts(rawNormalise(p, doc.strip_chars, doc.space_chars))),
  ]),
);

/** Tokenise text exactly as the Python gate does (NFKC, lowercase, punctuation to spaces). */
export function normalise(text: string): string[] {
  return rawNormalise(text, doc.strip_chars, doc.space_chars);
}

/** Spans where `part` occurs as a contiguous token sequence. */
function contiguous(tokens: readonly string[], part: readonly string[]): Span[] {
  const spans: Span[] = [];
  const width = part.length;
  for (let start = 0; start + width <= tokens.length; start += 1) {
    if (part.every((word, k) => tokens[start + k] === word)) spans.push([start, start + width]);
  }
  return spans;
}

/**
 * Return half-open token spans where any phrase of `category` occurs. A one-part phrase must be
 * contiguous; a multi-part (`a + b`) phrase matches when every part occurs, in any order, within
 * the `unordered` window of the first part, and the span covers all of them.
 */
function find(tokens: readonly string[], category: string): Span[] {
  const window = doc.windows.unordered;
  const spans: Span[] = [];
  for (const phrase of TERMS[category] ?? []) {
    const [first, ...rest] = phrase;
    if (first === undefined) continue;
    for (const anchor of contiguous(tokens, first)) {
      const covered: Span[] = [anchor];
      let complete = true;
      for (const part of rest) {
        const hits = contiguous(tokens, part).filter((s) => distance(anchor, s) <= window);
        if (hits.length === 0) {
          complete = false;
          break;
        }
        covered.push(hits.reduce((best, s) => (distance(anchor, s) < distance(anchor, best) ? s : best)));
      }
      if (complete) spans.push([Math.min(...covered.map((s) => s[0])), Math.max(...covered.map((s) => s[1]))]);
    }
  }
  return spans;
}

/** Token distance between two spans; 0 when they overlap, 1 when adjacent. */
function distance(a: Span, b: Span): number {
  if (a[1] <= b[0]) return b[0] - a[1] + 1;
  if (b[1] <= a[0]) return a[0] - b[1] + 1;
  return 0;
}

/** True if any span in `others` (not overlapping `span`) lies within `window` tokens. */
function near(span: Span, others: readonly Span[], window: number): boolean {
  return others.some((o) => {
    const d = distance(span, o);
    return d > 0 && d <= window;
  });
}

/** Classify one hazard mention as negated, past, active or present. */
function classify(tokens: readonly string[], span: Span): Status {
  const negWin = doc.windows.negation;
  const actWin = doc.windows.active;
  const pasts = find(tokens, 'past_future');
  if (near(span, find(tokens, 'negation'), negWin)) return 'negated';
  const actives = find(tokens, 'active').filter((a) => {
    const d = distance(span, a);
    return d > 0 && d <= actWin;
  });
  if (near(span, pasts, negWin) || actives.some((a) => near(a, pasts, negWin))) return 'past';
  return actives.length > 0 ? 'active' : 'present';
}

class Findings {
  kinds = new Set<string>();
  questions = new Set<string>();
  state: SafetyState = 'clear';

  raiseTo(state: SafetyState, kind?: string): void {
    if (SEVERITY[state] > SEVERITY[this.state]) this.state = state;
    if (kind !== undefined) this.kinds.add(kind);
  }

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

/** Return the status of every hazard mention, by category. */
function hazardMentions(tokens: readonly string[]): Map<string, Status[]> {
  const found = new Map<string, Status[]>();
  const fuelHeater = [...find(tokens, 'kerosene'), ...find(tokens, 'gas_heater')];
  for (const category of HAZARDS) {
    for (const span of find(tokens, category)) {
      if (category === 'heater' && fuelHeater.some((s) => distance(span, s) <= 2)) continue;
      const list = found.get(category) ?? [];
      list.push(classify(tokens, span));
      found.set(category, list);
    }
  }
  return found;
}

/** Fire, a home filling with smoke and a gas leak: present or active means emergency. */
function assessTextHazards(tokens: readonly string[], out: Findings): void {
  const combustion = FIRE_OVERLAPS.flatMap((c) => find(tokens, c));
  for (const [category, kinds] of TEXT_HAZARDS) {
    for (const span of find(tokens, category)) {
      if (category === 'fire' && combustion.some((c) => distance(span, c) === 0)) continue;
      const status = classify(tokens, span);
      if (status === 'active' || status === 'present') for (const kind of kinds) out.raiseTo('emergency', kind);
    }
  }
}

/** Apply the decision table to one classified hazard mention. */
function applyMention(category: string, status: Status, vent: Ventilation, confirmedNone: boolean, out: Findings): void {
  if (status === 'negated' || status === 'past') {
    if (!confirmedNone) out.ask('q_burning_now');
    return;
  }
  if (status === 'present' && confirmedNone && vent !== 'closed' && category !== 'co') return;
  if (category === 'co') out.raiseTo('emergency', 'co');
  else if (category === 'charcoal') {
    if (status === 'active' || vent === 'closed') out.raiseTo('emergency', 'co');
    else out.ask('q_burning_now');
  } else if (category === 'biomass') {
    if (vent === 'closed') out.raiseTo('emergency', 'co');
    else if (status === 'active' && vent === 'unknown') out.ask('q_ventilation');
    else if (status === 'present') out.ask('q_burning_now');
  } else if (category === 'kerosene' || category === 'gas_heater') {
    if (vent === 'closed' || (status === 'active' && vent === 'unknown')) out.raiseTo('emergency', 'co');
    else if (status === 'active') out.ask('q_heater_vent');
    else out.ask('q_burning_now');
  } else out.ask('q_burning_now');
}

/** Route red-flag and urgent symptoms named in text. */
function assessSymptoms(tokens: readonly string[], out: Findings): void {
  const negations = find(tokens, 'negation');
  const present = (category: string): boolean => find(tokens, category).some((s) => !near(s, negations, doc.windows.negation));
  if (['blue_lips', 'cant_speak', 'severe_breathing', 'chest_pain'].some(present)) {
    out.raiseTo('emergency', 'severe');
  }
  if (present('fast_breathing')) {
    out.raiseTo('urgent', find(tokens, 'child').length > 0 ? 'child_fast' : 'urgent_breath');
  }
  if (present('breathless')) out.raiseTo('urgent', 'urgent_breath');
}

/** Severity level of a template kind. */
const kindLevel = (kind: string): number => (EMERGENCY_KINDS.includes(kind) ? SEVERITY.emergency : SEVERITY.urgent);

/**
 * Route structured flags plus free text to clear, clarify, urgent or emergency.
 * The text is never stored or sent; emergency results carry help template IDs. With `flags`
 * null (no household answers yet) only the text is screened and nothing counts as confirmed none.
 */
export function assessSafety(flags: SafetyFlags | null, text: string, ventilation: Ventilation): SafetyResult {
  const out = new Findings();
  if (flags !== null) assessFlags(flags, ventilation, out);
  const tokens = normalise(text);
  const skip = new Set(['active', 'negation', 'past_future']);
  const matched = Object.keys(TERMS)
    .filter((c) => !skip.has(c) && find(tokens, c).length > 0)
    .sort();
  const mentions = hazardMentions(tokens);
  const combustionNamed = mentions.size > 0 || find(tokens, 'fumes').length > 0;
  if (combustionNamed && find(tokens, 'illness').length > 0) out.raiseTo('emergency', 'co');
  assessTextHazards(tokens, out);
  const vent: Ventilation = find(tokens, 'closed').length > 0 || ventilation === 'closed' ? 'closed' : ventilation;
  const confirmedNone = flags !== null && flags.burning_now === 'none';
  for (const [category, statuses] of mentions) {
    for (const status of statuses) applyMention(category, status, vent, confirmedNone, out);
  }
  assessSymptoms(tokens, out);
  const level = SEVERITY[out.state];
  const kinds = KIND_ORDER.filter((k) => out.kinds.has(k) && kindLevel(k) === level);
  const questionId = out.state === 'clarify' ? (QUESTION_ORDER.find((q) => out.questions.has(q)) ?? null) : null;
  return {
    state: out.state,
    kinds,
    templateIds: kinds,
    questionId,
    medicine: find(tokens, 'medicine').length > 0,
    matched,
  };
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
