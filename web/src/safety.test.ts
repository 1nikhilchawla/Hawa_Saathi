import { describe, expect, it } from 'vitest';
import { assessSafety, helpLines, normalise, routeFor, sharedVectors, type SafetyFlags, type Ventilation } from './safety';

interface Vector {
  id: string;
  text: string;
  flags?: Partial<SafetyFlags>;
  ventilation?: Ventilation;
  expect: string;
  kinds: string[];
  medicine?: boolean;
  question: string | null;
}

const vectors = sharedVectors.vectors as Vector[];
const defaults = sharedVectors.defaults.flags as SafetyFlags;

describe('S01 shared safety vectors (TypeScript runtime)', () => {
  it.each(vectors.map((v) => [v.id, v] as const))('routes %s like the Python gate', (_id, vector) => {
    const flags = { ...defaults, ...vector.flags };
    const result = assessSafety(flags, vector.text, vector.ventilation ?? 'unknown');
    expect(result.state).toBe(vector.expect);
    expect(result.kinds).toEqual(vector.kinds);
    expect(result.medicine).toBe(vector.medicine ?? false);
    expect(result.questionId === null).toBe(result.state !== 'clarify');
    expect(result.questionId).toBe(vector.question);
  });

  it.each(vectors.map((v) => [v.id, v] as const))('sends %s to the Help route exactly when it is not clear', (_id, vector) => {
    const flags = { ...defaults, ...vector.flags };
    const route = routeFor(assessSafety(flags, vector.text, vector.ventilation ?? 'unknown'));
    expect(route).toBe(vector.expect === 'clear' ? null : 'help');
  });

  it('normalises with NFKC, lowercase and collapsed whitespace', () => {
    expect(normalise('  ANGITHI\tjal   rahi!! ')).toEqual(['angithi', 'jal', 'rahi']);
    expect(normalise("can't speak")).toEqual(['cant', 'speak']);
    expect(normalise('ＡＮＧＩＴＨＩ')).toEqual(['angithi']);
  });
});

describe('SEC-01 concept rules (TypeScript runtime)', () => {
  it.each([
    ['cylinder se gas nikal rahi hai', ['gas_leak']],
    ['sans lene mein bahut takleef', ['severe']],
    ['bacche ki pasliyan andar ja rahi hain', ['severe', 'child_fast']],
  ])('routes the audit miss "%s" to emergency help', (text, kinds) => {
    const result = assessSafety(null, text, 'unknown');
    expect(result.state).toBe('emergency');
    expect(result.kinds).toEqual(kinds);
  });

  it('asks about fuel and anyone else unwell for vomiting alone, never abstaining', () => {
    const result = assessSafety(null, 'ulti aa rahi hai', 'unknown');
    expect(result.state).toBe('clarify');
    expect(result.questionId).toBe('q_co_symptom');
  });
});

describe('SEC-02 exclusions (TypeScript runtime)', () => {
  it('a fire drill, an extinguisher or stomach gas never shows the 112 screen', () => {
    for (const text of ['school mein fire drill hai', 'fire extinguisher kaun sa lena chahiye?', 'pet mein gas nikal rahi hai']) {
      expect(assessSafety(null, text, 'unknown').state).not.toMatch(/emergency|urgent/);
    }
  });

  it('a negated exclusion keeps the emergency: "aag lagi hai, drill nahi hai"', () => {
    const result = assessSafety(null, 'aag lagi hai, drill nahi hai', 'unknown');
    expect(result.state).toBe('emergency');
    expect(result.kinds).toEqual(['fire']);
  });
});

describe('S02 help copy', () => {
  it('renders 112 from the india_help slot in English and Hindi', () => {
    for (const line of helpLines(['co', 'severe', 'child_fast', 'urgent_breath', 'medicine'])) {
      expect(line.en).toContain('112');
      expect(line.hi).toContain('112');
      expect(line.en + line.hi).not.toContain('{india_help}');
      expect(line.reviewStatus).toContain('review pending');
    }
  });
});
