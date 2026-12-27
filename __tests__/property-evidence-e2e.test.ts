/**
 * PEVID-DOC REQ-PEVID-009 — the Phase 4 exit, end to end on a real TypeScript
 * project: real fast-check properties under vitest with V8 coverage, indexed
 * by SpecShip, scored by the lite tier (and the full tier with a Stryker
 * report in its real format — StrykerJS itself is not a dependency here).
 *
 * The project reuses this checkout's node_modules (vitest, fast-check,
 * @vitest/coverage-v8), as stack-e2e does.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import SpecShip from '../src';
import { createIndexCodeView } from '../src/properties/code-view';
import { runPropertyEvidence, type EvidenceReport, type PropertyEvidence } from '../src/properties/evidence/tier';
import { formatEvidence } from '../src/properties/evidence/format';

const ROOT = path.join(__dirname, '..');
const available = ['vitest', 'fast-check', '@vitest/coverage-v8'].every((p) => fs.existsSync(path.join(ROOT, 'node_modules', p)));

const FEE_TS = `export function fee(amount: number): number {
  if (amount <= 0) {
    return 0;
  }
  return amount + 1;
}

export function cap(amount: number): number {
  if (amount > 50) {
    return amount + 1;
  }
  return Math.min(amount, 100);
}

export function untouched(n: number): number {
  if (n > 2) {
    return n * 2;
  }
  return n;
}
`;

const FEE_TEST = `import { it } from 'vitest';
import fc from 'fast-check';
import { cap, fee } from '../src/fee';

it('REQ-FEE-001.P1: the fee never goes below zero and exceeds a positive amount', function reqFee001P1() {
  fc.assert(fc.property(fc.integer({ min: -10, max: 10 }), (a) => fee(a) >= 0 && (a <= 0 || fee(a) > a)));
});

it('REQ-FEE-001.P2: the cap never exceeds 100', function reqFee001P2() {
  fc.assert(fc.property(fc.integer({ min: 0, max: 1000 }), (a) => cap(a) <= 100));
});

it('REQ-FEE-001.P3: a fee on round amounts is positive', function reqFee001P3() {
  fc.assert(fc.property(fc.integer({ min: 1, max: 1000 }), (a) => {
    fc.pre(a % 10 === 0);
    return fee(a) > 0;
  }));
});

it('REQ-FEE-001.P4: untouched doubles large numbers', function reqFee001P4() {
  // Deliberately never calls its target: reach is 0.
  fc.assert(fc.property(fc.integer({ min: 3, max: 100 }), (n) => fee(n) > 0));
});

it('an example test that is not a property', function other() {
  if (fee(4) !== 5) throw new Error('fee(4)');
});
`;

const SPEC = `---
id: FEE-DOC
title: Fee fixture
---

<!-- id: FEE-DOC -->
# Fee fixture

<!-- id: REQ-FEE-001 -->
## The fee MUST never be negative and the cap MUST hold

implementations:
  - src/fee.ts:fee
  - src/fee.ts:cap

## Acceptance
<!-- id: REQ-FEE-001.A1 -->
- The fee is never below zero.

## Properties
<!-- id: REQ-FEE-001.P1 -->
- The fee is never below zero, and exceeds every positive amount.
  kind: invariant
  target: src/fee.ts:fee
  inputs: amount -10..10
  oracle: fee(a) >= 0 and (a <= 0 or fee(a) > a)
  covers: A1
<!-- id: REQ-FEE-001.P2 -->
- The cap never exceeds 100.
  kind: invariant
  target: src/fee.ts:cap
  inputs: amount 0..1000
  oracle: cap(a) <= 100
  covers: A1
<!-- id: REQ-FEE-001.P3 -->
- A fee on a round amount is positive.
  kind: invariant
  target: src/fee.ts:fee
  inputs: amount 1..1000, multiples of ten
  oracle: fee(a) > 0
  covers: A1
<!-- id: REQ-FEE-001.P4 -->
- Untouched doubles every number above two.
  kind: metamorphic
  target: src/fee.ts:untouched
  inputs: n 3..100
  oracle: untouched(n) == 2 * n
  covers: A1
`;

/** A StrykerJS mutation-testing-elements report for src/fee.ts (lines 1–6 are fee). */
function strykerReport(): string {
  return JSON.stringify({
    schemaVersion: '2',
    thresholds: { high: 80, low: 60 },
    files: {
      'src/fee.ts': {
        language: 'typescript',
        source: FEE_TS,
        mutants: [
          { id: '1', mutatorName: 'EqualityOperator', replacement: 'amount < 0', location: { start: { line: 2, column: 7 }, end: { line: 2, column: 18 } }, status: 'Survived', coveredBy: ['t1'] },
          { id: '2', mutatorName: 'ArithmeticOperator', replacement: 'amount - 1', location: { start: { line: 5, column: 10 }, end: { line: 5, column: 20 } }, status: 'Killed', killedBy: ['t1'] },
          { id: '3', mutatorName: 'BlockStatement', replacement: '{}', location: { start: { line: 2, column: 20 }, end: { line: 4, column: 4 } }, status: 'Killed', killedBy: ['t9'] },
          { id: '4', mutatorName: 'ConditionalExpression', replacement: 'false', location: { start: { line: 2, column: 7 }, end: { line: 2, column: 18 } }, status: 'Killed', killedBy: ['t1'] },
          { id: '5', mutatorName: 'ArithmeticOperator', replacement: 'n / 2', location: { start: { line: 17, column: 12 }, end: { line: 17, column: 17 } }, status: 'NoCoverage' },
        ],
      },
    },
    testFiles: {
      '__tests__/fee.test.ts': {
        tests: [
          { id: 't1', name: 'REQ-FEE-001.P1: the fee never goes below zero and exceeds a positive amount' },
          { id: 't9', name: 'an example test that is not a property' },
        ],
      },
    },
  });
}

let dir = '';
let lite: EvidenceReport;
let full: EvidenceReport;

const prop = (r: EvidenceReport, id: string): PropertyEvidence => r.properties.find((p) => p.propertyId === id)!;

beforeAll(async () => {
  if (!available) return;
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pevid-e2e-'));
  const files: Record<string, string> = {
    'package.json': JSON.stringify({ name: 'fee', private: true, type: 'module', devDependencies: { vitest: '*', 'fast-check': '*' } }),
    'src/fee.ts': FEE_TS,
    '__tests__/fee.test.ts': FEE_TEST,
    'specs/fee.md': SPEC,
    'reports/mutation/mutation.json': strykerReport(),
  };
  for (const [rel, body] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), body);
  }
  fs.symlinkSync(path.join(ROOT, 'node_modules'), path.join(dir, 'node_modules'), 'dir');
  const cg = await SpecShip.init(dir);
  try {
    await cg.indexAll();
    const codeView = createIndexCodeView(cg);
    lite = runPropertyEvidence({ projectRoot: dir, tier: 'lite', requirementIds: ['REQ-FEE-001'], codeView });
    full = runPropertyEvidence({
      projectRoot: dir,
      tier: 'full',
      changedFiles: ['src/fee.ts'],
      mutationReport: 'reports/mutation/mutation.json',
      codeView,
    });
  } finally {
    cg.close();
  }
}, 240_000);

afterAll(() => {
  if (dir) fs.rmSync(dir, { recursive: true, force: true });
});

describe.skipIf(!available)('REQ-PEVID-009 — real fast-check properties reach each result', () => {
  it('REQ-PEVID-009.A1: a filtered generator and an unreached target are each vacuous', function reqPevid009A1() {
    const discards = prop(lite, 'REQ-FEE-001.P3');
    expect(discards.result, formatEvidence(lite)).toBe('vacuous');
    expect(discards.reasons.join('\n')).toMatch(/generator health: .*discarded/);
    expect(discards.run!.discards!).toBeGreaterThan(discards.run!.tries! * 0.25);

    const unreached = prop(lite, 'REQ-FEE-001.P4');
    expect(unreached.result).toBe('vacuous');
    expect(unreached.reach!.value).toBe(0);
    expect(unreached.reasons.join('\n')).toMatch(/reach: 0%/);
  });

  it('REQ-PEVID-009.A2: a planted bug is falsified with its seed and shrunk input, and pinned', function reqPevid009A2() {
    const bug = prop(lite, 'REQ-FEE-001.P2');
    expect(bug.result).toBe('falsified');
    expect(bug.run!.seed).toBe(String(lite.seed));
    expect(bug.run!.counterexample).toBe('[100]');
    expect(bug.run!.shrinks!).toBeGreaterThan(0);
    expect(bug.pin?.file).toBe(path.join('specs', 'ledgers', 'REQ-FEE-001.pins.yaml'));
    const pins = fs.readFileSync(path.join(dir, 'specs', 'ledgers', 'REQ-FEE-001.pins.yaml'), 'utf-8');
    expect(pins).toContain('REQ-FEE-001.P2');
    expect(pins).toContain('examples: [[100]]');
  });

  it('REQ-PEVID-009.A3: a sound property is held with its reach, inside the two-minute limit', function reqPevid009A3() {
    const ok = prop(lite, 'REQ-FEE-001.P1');
    expect(ok.result, formatEvidence(lite)).toBe('held');
    expect(ok.reach!.value).toBeGreaterThanOrEqual(0.8);
    expect(ok.run!.tries).toBe(100);
    expect(ok.run!.boundaries).toEqual({ declared: [-10, 10], produced: [-10, 10] });
    expect(lite.timeLimitMs).toBe(120_000);
    expect(lite.elapsedMs).toBeLessThan(120_000);
    expect(formatEvidence(lite)).toMatch(/PROPERTY_EVIDENCE_RESULT=falsified$/);
  });

  it('REQ-PEVID-009.A4: in the full tier a property that kills too few target mutants is vacuous and its survivors are listed', function reqPevid009A4() {
    const p1 = prop(full, 'REQ-FEE-001.P1');
    expect(p1.run!.tries).toBe(1000);
    expect(p1.result).toBe('vacuous');
    expect(p1.bite).toMatchObject({ killed: 2, survived: 2, value: 0.5 });
    expect(p1.reasons.join('\n')).toMatch(/bite: 50% .*threshold 70%/);
    const text = formatEvidence(full);
    expect(text).toContain('SURVIVING_MUTANTS_BEGIN REQ-FEE-001.P1');
    expect(text).toContain('src/fee.ts:2 EqualityOperator: `amount <= 0` → `amount < 0` (Survived)');
    expect(text).toContain('src/fee.ts:2 BlockStatement');
  });
});
