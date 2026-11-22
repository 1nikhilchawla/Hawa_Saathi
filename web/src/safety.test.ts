import { describe, expect, it } from 'vitest';
import { assessSafety, helpLines, normalise, sharedVectors, type SafetyFlags, type Ventilation } from './safety';

interface Vector {
  id: string;
  text: string;
  flags?: Partial<SafetyFlags>;
  ventilation?: Ventilation;
  expect: string;
  kinds: string[];
  medicine?: boolean;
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
  });

  it('normalises with NFKC, lowercase and collapsed whitespace', () => {
    expect(normalise('  ANGITHI\tjal   rahi!! ')).toEqual(['angithi', 'jal', 'rahi']);
    expect(normalise("can't speak")).toEqual(['cant', 'speak']);
    expect(normalise('ＡＮＧＩＴＨＩ')).toEqual(['angithi']);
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
