/**
 * BASE-DOC properties: REQ-BASE-006.P1 (the Gemini token reader is total and
 * returns only non-negative integers) and REQ-BASE-010.P1 (nearest-rank
 * median and p90 are members of the set, ordered within it). Fixed seeds.
 */
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { readGeminiTokenStats } from '../src/workflows/agents/gemini';
import { percentile } from '../src/baseline/report';

const KEYS = ['input_tokens', 'output_tokens', 'total_tokens', 'cached', 'input', 'models', 'tokens', 'prompt', 'candidates', 'thoughts', 'total'];
const leaf = fc.oneof(
  fc.constant(null),
  fc.boolean(),
  fc.double({ min: -1e12, max: 1e12 }),
  fc.constantFrom(Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, -0),
  fc.integer({ min: -1e9, max: 1e9 }),
  fc.string({ maxLength: 8 }),
);
const { value } = fc.letrec<{ value: unknown }>((tie) => ({
  value: fc.oneof(
    { depthSize: 'small', maxDepth: 4 },
    leaf,
    fc.array(tie('value'), { maxLength: 4 }),
    fc.dictionary(fc.constantFrom(...KEYS, 'gemini-3.8-flash'), tie('value'), { maxKeys: 6 }),
  ),
}));

function okCount(n: unknown): boolean {
  return n === undefined || (typeof n === 'number' && Number.isSafeInteger(n) && n >= 0);
}

function reqBase006P1(): void {
  fc.assert(
    fc.property(value, (stats) => {
      const r = readGeminiTokenStats(stats);
      if (r === undefined) return true;
      const blocks = [r, ...Object.values(r.byModel ?? {})];
      return blocks.every((b) => okCount(b.input) && okCount(b.output) && okCount(b.total) && okCount(b.cached));
    }),
    { seed: 20261228, numRuns: 1000 },
  );
  expect(readGeminiTokenStats({ input_tokens: 5, output_tokens: 6 })).toEqual({ input: 5, output: 6, total: 11 });
}

function reqBase010P1(): void {
  fc.assert(
    fc.property(fc.array(fc.integer({ min: 0, max: 1e9 }), { minLength: 1, maxLength: 200 }), (xs) => {
      const m = percentile(xs, 50)!;
      const p = percentile(xs, 90)!;
      const lo = Math.min(...xs);
      const hi = Math.max(...xs);
      return xs.includes(m) && xs.includes(p) && lo <= m && m <= p && p <= hi;
    }),
    { seed: 20261228, numRuns: 500 },
  );
  expect(percentile([], 50)).toBeNull();
}

describe('BASE-DOC — baseline properties', () => {
  it('REQ-BASE-006.P1: reading Gemini result stats never throws and yields only non-negative integers', reqBase006P1);
  it('REQ-BASE-010.P1: median and p90 are members of the set, ordered between its minimum and maximum', reqBase010P1);
});
