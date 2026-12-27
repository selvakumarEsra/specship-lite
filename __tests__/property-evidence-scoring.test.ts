/**
 * PEVID-DOC REQ-PEVID-002 / 003 / 004 — reach from each coverage format,
 * bite from each mutation format, and the four results. Reports are in each
 * tool's real format; the scoring functions also carry fast-check properties.
 */
import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import {
  computeReach,
  parseCoberturaXml,
  parseGoCoverprofile,
  parseIstanbulCoverage,
  parseJacocoXml,
  pointsForFile,
  type CoveragePoint,
} from '../src/properties/evidence/coverage';
import { computeBite, parseGremlinsReport, parsePitXml, parseStrykerReport, type Mutant, type MutantStatus } from '../src/properties/evidence/mutants';
import { decideResult, type DecideInput } from '../src/properties/evidence/decide';
import { TIER_BUDGETS, seedForCommit } from '../src/properties/evidence/budgets';
import type { PropertyRunRecord } from '../src/properties/evidence/runs';

const JACOCO = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><!DOCTYPE report PUBLIC "-//JACOCO//DTD Report 1.1//EN" "report.dtd"><report name="billing"><sessioninfo id="host-1" start="1735380000000" dump="1735380001000"/><package name="com/acme"><class name="com/acme/Billing" sourcefilename="Billing.java"><method name="fee" desc="(I)I" line="4"><counter type="INSTRUCTION" missed="2" covered="6"/><counter type="BRANCH" missed="1" covered="1"/><counter type="LINE" missed="1" covered="2"/><counter type="METHOD" missed="0" covered="1"/></method><method name="unused" desc="()V" line="10"><counter type="INSTRUCTION" missed="2" covered="0"/><counter type="METHOD" missed="1" covered="0"/></method></class><sourcefile name="Billing.java"><line nr="4" mi="0" ci="3" mb="1" cb="1"/><line nr="5" mi="2" ci="0" mb="0" cb="0"/><line nr="7" mi="0" ci="3" mb="0" cb="0"/><line nr="10" mi="2" ci="0" mb="0" cb="0"/><counter type="BRANCH" missed="1" covered="1"/></sourcefile></package></report>`;

const COBERTURA = `<?xml version="1.0" ?>
<coverage version="7.6.1" timestamp="1735380000000" lines-valid="4" lines-covered="3" line-rate="0.75" branches-covered="1" branches-valid="2" branch-rate="0.5" complexity="0">
	<sources><source>/proj</source></sources>
	<packages><package name="." line-rate="0.75" branch-rate="0.5" complexity="0"><classes>
		<class name="billing.py" filename="billing.py" complexity="0" line-rate="0.75" branch-rate="0.5"><methods/><lines>
			<line number="1" hits="1"/>
			<line number="2" hits="1" branch="true" condition-coverage="50% (1/2)" missing-branches="3"/>
			<line number="3" hits="0"/>
			<line number="4" hits="1"/>
		</lines></class>
	</classes></package></packages>
</coverage>`;

const COVERPROFILE = `mode: set
example.com/shop/billing/charge.go:3.26,4.12 1 1
example.com/shop/billing/charge.go:4.12,6.3 1 0
example.com/shop/billing/charge.go:7.2,7.14 1 1
example.com/shop/billing/other.go:3.20,5.2 2 0
`;

const ISTANBUL = JSON.stringify({
  '/proj/src/fee.ts': {
    path: '/proj/src/fee.ts',
    statementMap: { '0': { start: { line: 2, column: 2 }, end: { line: 2, column: 20 } }, '1': { start: { line: 3, column: 4 }, end: { line: 3, column: 13 } }, '2': { start: { line: 9, column: 2 }, end: { line: 9, column: 10 } } },
    s: { '0': 4, '1': 0, '2': 0 },
    fnMap: { '0': { name: 'fee', decl: { start: { line: 1, column: 16 }, end: { line: 1, column: 19 } }, loc: { start: { line: 1, column: 0 }, end: { line: 6, column: 1 } }, line: 1 } },
    f: { '0': 4 },
    branchMap: { '0': { type: 'if', line: 2, loc: { start: { line: 2, column: 2 }, end: { line: 4, column: 3 } }, locations: [{ start: { line: 2, column: 2 }, end: { line: 4, column: 3 } }, { start: { line: 2, column: 2 }, end: { line: 4, column: 3 } }] } },
    b: { '0': [0, 4] },
  },
});

const STRYKER = JSON.stringify({
  schemaVersion: '2',
  thresholds: { high: 80, low: 60 },
  files: {
    'src/fee.ts': {
      language: 'typescript',
      source: 'export function fee(a: number): number {\n  return a + 1;\n}\n',
      mutants: [
        { id: '1', mutatorName: 'ArithmeticOperator', replacement: 'a - 1', location: { start: { line: 2, column: 10 }, end: { line: 2, column: 15 } }, status: 'Killed', killedBy: ['t1'] },
        { id: '2', mutatorName: 'BlockStatement', replacement: '{}', location: { start: { line: 1, column: 40 }, end: { line: 3, column: 2 } }, status: 'Survived', coveredBy: ['t1'] },
        { id: '3', mutatorName: 'ArithmeticOperator', replacement: 'a * 1', location: { start: { line: 2, column: 10 }, end: { line: 2, column: 15 } }, status: 'Pending' },
        { id: '4', mutatorName: 'StringLiteral', replacement: '""', location: { start: { line: 2, column: 10 }, end: { line: 2, column: 15 } }, status: 'CompileError' },
        { id: '5', mutatorName: 'ArithmeticOperator', replacement: 'a / 1', location: { start: { line: 2, column: 10 }, end: { line: 2, column: 15 } }, status: 'Killed', killedBy: ['t2'] },
      ],
    },
  },
  testFiles: { 'test/fee.test.ts': { tests: [{ id: 't1', name: 'REQ-FEE-001.P1: fee is above' }, { id: 't2', name: 'fee example' }] } },
});

const PIT = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<mutations partial="true">
<mutation detected='true' status='KILLED' numberOfTestsRun='2'><sourceFile>Billing.java</sourceFile><mutatedClass>com.acme.Billing</mutatedClass><mutatedMethod>fee</mutatedMethod><methodDescription>(I)I</methodDescription><lineNumber>5</lineNumber><mutator>org.pitest.mutationtest.engine.gregor.mutators.MathMutator</mutator><indexes><index>4</index></indexes><blocks><block>0</block></blocks><killingTest>com.acme.FeeProperties.[engine:jqwik]/[class:com.acme.FeeProperties]/[property:reqPay014P1()]</killingTest><description>Replaced integer addition with subtraction</description></mutation>
<mutation detected='false' status='SURVIVED' numberOfTestsRun='2'><sourceFile>Billing.java</sourceFile><mutatedClass>com.acme.Billing</mutatedClass><mutatedMethod>fee</mutatedMethod><methodDescription>(I)I</methodDescription><lineNumber>4</lineNumber><mutator>org.pitest.mutationtest.engine.gregor.mutators.ConditionalsBoundaryMutator</mutator><indexes><index>2</index></indexes><blocks><block>0</block></blocks><killingTest/><description>changed conditional boundary</description></mutation>
<mutation detected='false' status='NOT_STARTED' numberOfTestsRun='0'><sourceFile>Billing.java</sourceFile><mutatedClass>com.acme.Billing</mutatedClass><mutatedMethod>fee</mutatedMethod><methodDescription>(I)I</methodDescription><lineNumber>6</lineNumber><mutator>org.pitest.mutationtest.engine.gregor.mutators.returns.PrimitiveReturnsMutator</mutator><indexes><index>7</index></indexes><blocks><block>1</block></blocks><killingTest/><description>replaced int return with 0</description></mutation>
</mutations>`;

const GREMLINS = JSON.stringify({
  go_module: 'example.com/shop',
  files: [{ file_name: 'billing/charge.go', mutations: [
    { line: 3, column: 30, type: 'ARITHMETIC_BASE', status: 'KILLED' },
    { line: 4, column: 7, type: 'CONDITIONALS_BOUNDARY', status: 'LIVED' },
    { line: 5, column: 9, type: 'INCREMENT_DECREMENT', status: 'NOT COVERED' },
    { line: 6, column: 2, type: 'INVERT_NEGATIVES', status: 'NOT VIABLE' },
    { line: 6, column: 3, type: 'ARITHMETIC_BASE', status: 'TIMED OUT' },
  ] }],
  test_efficacy: 50,
  mutations_coverage: 75,
  mutants_total: 5,
});

const passingRun = (over: Partial<PropertyRunRecord> = {}): PropertyRunRecord => ({
  test: 'REQ-X-001.P1', framework: 'fast-check', tries: 100, discards: 0, seed: '42', failed: false, ...over,
});

describe('REQ-PEVID-002 — reach is the coverage of the target from the property test alone', () => {
  it('REQ-PEVID-002.A1: Istanbul/V8, JaCoCo, Cobertura and Go coverprofile are each read into points per file', function reqPevid002A1() {
    const ist = parseIstanbulCoverage(ISTANBUL, '/proj');
    expect([...ist.keys()]).toEqual(['src/fee.ts']);
    expect(ist.get('src/fee.ts')!.filter((p) => p.kind === 'branch').map((p) => p.covered)).toEqual([false, true]);

    const jac = parseJacocoXml(JACOCO);
    expect(pointsForFile(jac, 'src/main/java/com/acme/Billing.java')!.filter((p) => p.line === 4 && p.kind === 'branch')).toHaveLength(2);

    const cob = parseCoberturaXml(COBERTURA, '/proj');
    expect(cob.get('billing.py')!.filter((p) => p.kind === 'branch').map((p) => p.covered)).toEqual([true, false]);

    const go = parseGoCoverprofile(COVERPROFILE);
    expect(pointsForFile(go, 'billing/charge.go')!.map((p) => p.covered)).toEqual([true, false, true]);
    expect(() => parseGoCoverprofile('not a profile')).toThrow(/mode/);
  });

  it('REQ-PEVID-002.A2: reach is branch share, else statement share, and 0 for a target that never ran', function reqPevid002A2() {
    const jac = pointsForFile(parseJacocoXml(JACOCO), 'src/main/java/com/acme/Billing.java')!;
    expect(computeReach(jac, { start: 4, end: 8 })).toMatchObject({ reach: 0.5, basis: 'branch' });
    expect(computeReach(jac, { start: 10, end: 11 })).toMatchObject({ reach: 0, basis: 'function' });
    const go = pointsForFile(parseGoCoverprofile(COVERPROFILE), 'billing/charge.go')!;
    expect(computeReach(go, { start: 3, end: 8 })).toMatchObject({ basis: 'statement', covered: 2, total: 3 });
    expect(computeReach([], { start: 1, end: 9 })).toEqual({ reach: 0, basis: 'none', covered: 0, total: 0 });
    const cob = parseCoberturaXml(COBERTURA, '/proj').get('billing.py')!;
    expect(computeReach(cob, { start: 1, end: 4 }).reach).toBe(0.5);
  });

  it('REQ-PEVID-002.A3: points outside the range or in another file do not count', function reqPevid002A3() {
    const ist = parseIstanbulCoverage(ISTANBUL, '/proj').get('src/fee.ts')!;
    // Line 9's uncovered statement is outside fee (1..6).
    expect(computeReach(ist, { start: 1, end: 6 })).toMatchObject({ reach: 0.5, basis: 'branch' });
    const go = parseGoCoverprofile(COVERPROFILE);
    expect(pointsForFile(go, 'billing/charge.go')!.some((p) => p.line === 3 && !p.covered)).toBe(false);
  });

  const point = fc.record({
    line: fc.integer({ min: 1, max: 200 }),
    kind: fc.constantFrom<CoveragePoint['kind']>('branch', 'statement', 'function'),
    covered: fc.boolean(),
  });

  it('REQ-PEVID-002.P1: reach is in [0, 1] and covering one more in-range point never lowers it', function reqPevid002P1() {
    fc.assert(
      fc.property(fc.array(point, { maxLength: 40 }), fc.integer({ min: 1, max: 200 }), fc.integer({ min: 0, max: 100 }), fc.nat(), (pts, start, len, pick) => {
        const range = { start, end: start + len };
        const before = computeReach(pts, range).reach;
        expect(before).toBeGreaterThanOrEqual(0);
        expect(before).toBeLessThanOrEqual(1);
        const candidates = pts.map((p, i) => ({ p, i })).filter(({ p }) => !p.covered && p.line >= range.start && p.line <= range.end);
        if (!candidates.length) return;
        const { i } = candidates[pick % candidates.length]!;
        const after = computeReach(pts.map((p, j) => (j === i ? { ...p, covered: true } : p)), range).reach;
        expect(after).toBeGreaterThanOrEqual(before);
      }),
    );
  });
});

describe('REQ-PEVID-003 — bite is the share of target mutants the property test kills', () => {
  it('REQ-PEVID-003.A1: Stryker JSON, PIT XML and gremlins JSON are each read into mutants', function reqPevid003A1() {
    const s = parseStrykerReport(STRYKER);
    expect(s[0]).toMatchObject({ file: 'src/fee.ts', line: 2, mutator: 'ArithmeticOperator', replacement: 'a - 1', original: 'a + 1', status: 'killed', killedBy: ['REQ-FEE-001.P1: fee is above'] });
    const p = parsePitXml(PIT);
    expect(p[0]).toMatchObject({ file: 'com/acme/Billing.java', line: 5, mutator: 'MathMutator', status: 'killed', description: 'Replaced integer addition with subtraction' });
    expect(p[0]!.killedBy[0]).toContain('reqPay014P1');
    expect(p.map((m) => m.status)).toEqual(['killed', 'survived', 'pending']);
    const g = parseGremlinsReport(GREMLINS);
    expect(g.map((m) => m.status)).toEqual(['killed', 'survived', 'no-coverage', 'excluded', 'killed']);
    expect(g[0]).toMatchObject({ file: 'billing/charge.go', mutator: 'ARITHMETIC_BASE', killedBy: [] });
  });

  it('REQ-PEVID-003.A2: a mutant killed only by another test is a survivor for this property', function reqPevid003A2() {
    const isP1 = (n: string): boolean => n.includes('REQ-FEE-001.P1');
    const b = computeBite(parseStrykerReport(STRYKER), 'src/fee.ts', { start: 1, end: 3 }, isP1);
    // Killed by P1: #1. Survived: #2, and #5 (killed by the example test only).
    expect(b).toMatchObject({ killed: 1, survived: 2, partial: 1 });
    expect(b.bite).toBeCloseTo(1 / 3);
    const pit = computeBite(parsePitXml(PIT), 'src/main/java/com/acme/Billing.java', { start: 4, end: 6 }, (n) => n.includes('reqPay014P1'));
    expect(pit).toMatchObject({ killed: 1, survived: 1, partial: 1, bite: 0.5 });
  });

  it('REQ-PEVID-003.A3: never-started mutants are partial; compile errors and non-viable mutants count nowhere', function reqPevid003A3() {
    const b = computeBite(parseGremlinsReport(GREMLINS), 'billing/charge.go', { start: 3, end: 6 }, () => false);
    // Killed (no killer named → the isolated run): #1 and #5; survived #2, #3; #4 excluded.
    expect(b).toMatchObject({ killed: 2, survived: 2, partial: 0, bite: 0.5 });
    const s = computeBite(parseStrykerReport(STRYKER), 'src/fee.ts', { start: 1, end: 3 }, () => true);
    expect(s.killed + s.survived + s.partial).toBe(4); // the CompileError is left out
    expect(s.partial).toBe(1);
    expect(computeBite([], 'src/fee.ts', { start: 1, end: 3 }, () => true).bite).toBeNull();
  });

  it('REQ-PEVID-003.A4: each survivor carries its file, line, mutator and change', function reqPevid003A4() {
    const b = computeBite(parseStrykerReport(STRYKER), 'src/fee.ts', { start: 1, end: 3 }, (n) => n.includes('REQ-FEE-001.P1'));
    expect(b.survivors.map((m) => [m.file, m.line, m.mutator, m.replacement])).toEqual([
      ['src/fee.ts', 1, 'BlockStatement', '{}'],
      ['src/fee.ts', 2, 'ArithmeticOperator', 'a / 1'],
    ]);
    expect(b.survivors[1]!.original).toBe('a + 1');
  });

  const STATUSES: Array<[string, MutantStatus]> = [
    ['Killed', 'killed'], ['Survived', 'survived'], ['NoCoverage', 'no-coverage'], ['Timeout', 'killed'], ['Pending', 'pending'], ['CompileError', 'excluded'],
  ];

  it('REQ-PEVID-003.P1: killed + survived + partial equals the countable mutants in range, and bite is absent or in [0, 1]', function reqPevid003P1() {
    const mutant = fc.record({
      line: fc.integer({ min: 1, max: 200 }),
      status: fc.constantFrom(...STATUSES),
      killedBy: fc.subarray(['a', 'b', 'c', 'd'], { maxLength: 3 }),
    });
    fc.assert(
      fc.property(fc.array(mutant, { maxLength: 40 }), fc.integer({ min: 1, max: 200 }), fc.integer({ min: 0, max: 100 }), fc.subarray(['a', 'b', 'c', 'd']), (ms, start, len, mine) => {
        const mutants: Mutant[] = ms.map((m) => ({ file: 'f.ts', line: m.line, mutator: 'X', toolStatus: m.status[0], status: m.status[1], killedBy: m.killedBy }));
        const range = { start, end: start + len };
        const b = computeBite(mutants, 'f.ts', range, (n) => mine.includes(n));
        const countable = mutants.filter((m) => m.line >= range.start && m.line <= range.end && m.status !== 'excluded').length;
        expect(b.killed + b.survived + b.partial).toBe(countable);
        if (b.bite !== null) {
          expect(b.bite).toBeGreaterThanOrEqual(0);
          expect(b.bite).toBeLessThanOrEqual(1);
        }
      }),
    );
  });
});

describe('REQ-PEVID-004 — each property ends with exactly one of four results', () => {
  it('REQ-PEVID-004.A1: a counterexample is falsified with seed and shrunk input, whatever else holds', function reqPevid004A1() {
    const d = decideResult({
      tier: 'lite',
      run: passingRun({ failed: true, counterexample: '[100]', seed: '42', path: '0:1' }),
      reach: { value: 1 },
      passedFirst: true,
    });
    expect(d.result).toBe('falsified');
    expect(d.reasons[0]).toBe('counterexample [100] (seed 42, path 0:1)');
  });

  it('REQ-PEVID-004.A2: low reach, heavy discards, a missing boundary, low bite or passing first each make it vacuous', function reqPevid004A2() {
    const v = (input: Partial<DecideInput>): string[] => {
      const d = decideResult({ tier: 'lite', run: passingRun(), reach: { value: 1 }, ...input });
      expect(d.result).toBe('vacuous');
      return d.reasons;
    };
    expect(v({ reach: { value: 0.79 } })[0]).toMatch(/^reach: 79% .*threshold 80%/);
    expect(v({ run: passingRun({ tries: 100, discards: 26 }) })[0]).toMatch(/20\.6% of generated inputs discarded/);
    expect(v({ run: passingRun({ boundaries: { declared: [0, 9], produced: [0] } }) })[0]).toMatch(/boundary 9 never generated/);
    expect(v({ tier: 'full', bite: { value: 0.69, inScope: true } })[0]).toMatch(/^bite: 69% .*threshold 70%/);
    expect(v({ passedFirst: true })).toEqual(['passed before the code existed']);
    // Exactly at threshold is not vacuous.
    expect(decideResult({ tier: 'full', run: passingRun({ discards: 25 }), reach: { value: 0.8 }, bite: { value: 0.7, inScope: true } }).result).toBe('held');
  });

  it('REQ-PEVID-004.A3: no record, a failure without counterexample, the time limit or no runner is unrun', function reqPevid004A3() {
    expect(decideResult({ tier: 'lite', run: null })).toMatchObject({ result: 'unrun', reasons: ['no run record: no test tied to the property ran'] });
    expect(decideResult({ tier: 'lite', run: null, testFailure: 'Cannot find module ../src/fee' }).reasons[0]).toMatch(/failed before the property ran/);
    expect(decideResult({ tier: 'lite', run: passingRun({ failed: true, error: 'boom' }) })).toMatchObject({ result: 'unrun' });
    expect(decideResult({ tier: 'lite', run: passingRun(), unrunReason: 'time limit: stopped' }).result).toBe('unrun');
  });

  it('REQ-PEVID-004.A4: held when every measure passes; an unmeasured measure is a note in lite and unrun in full', function reqPevid004A4() {
    expect(decideResult({ tier: 'lite', run: passingRun(), reach: { value: 0.9 } })).toEqual({ result: 'held', reasons: [], notes: [] });
    const lite = decideResult({ tier: 'lite', run: passingRun(), reach: { value: null, error: 'no coverage provider' } });
    expect(lite.result).toBe('held');
    expect(lite.notes).toEqual(['reach not measured: no coverage provider']);
    const full = decideResult({ tier: 'full', run: passingRun(), reach: { value: 0.9 }, bite: { value: null, inScope: true, error: 'no mutation report' } });
    expect(full).toMatchObject({ result: 'unrun', reasons: ['bite not measured: no mutation report'] });
    // Out of mutation scope: no bite threshold.
    expect(decideResult({ tier: 'full', run: passingRun(), reach: { value: 0.9 }, bite: { value: 0.1, inScope: false } }).result).toBe('held');
  });

  it('REQ-PEVID-004.A5: tries and seeds follow the budgets table', function reqPevid004A5() {
    expect([TIER_BUDGETS.lite.tries, TIER_BUDGETS.full.tries, TIER_BUDGETS.nightly.tries]).toEqual([100, 1000, 10_000]);
    expect([TIER_BUDGETS.lite.seed, TIER_BUDGETS.full.seed, TIER_BUDGETS.nightly.seed]).toEqual(['commit', 'commit', 'random']);
    expect(TIER_BUDGETS.lite).toMatchObject({ reachThreshold: 0.8, discardCeiling: 0.2, biteThreshold: null, mutationScope: 'none', propertyTimeLimitMs: 120_000 });
    expect(TIER_BUDGETS.full).toMatchObject({ biteThreshold: 0.7, mutationScope: 'changed', mutationTimeLimitMs: 600_000 });
    expect(seedForCommit('abc123')).toBe(seedForCommit('abc123'));
    expect(seedForCommit('abc123')).not.toBe(seedForCommit('abc124'));
    expect(seedForCommit('abc123')).toBeLessThanOrEqual(0x7fffffff);
  });

  it('REQ-PEVID-004.P1: held only when nothing failed and every taken measure is at threshold; a counterexample is always falsified', function reqPevid004P1() {
    const opt = <T>(a: fc.Arbitrary<T>): fc.Arbitrary<T | undefined> => fc.option(a, { nil: undefined });
    fc.assert(
      fc.property(
        fc.constantFrom<DecideInput['tier']>('lite', 'full', 'nightly'),
        fc.constantFrom('absent', 'passed', 'failed'),
        fc.integer({ min: 0, max: 10_000 }),
        fc.integer({ min: 0, max: 10_000 }),
        opt(fc.double({ min: 0, max: 1, noNaN: true })),
        opt(fc.double({ min: 0, max: 1, noNaN: true })),
        fc.integer({ min: 0, max: 2 }),
        fc.constantFrom<boolean | null | undefined>(true, false, null, undefined),
        (tier, runKind, tries, discards, reach, bite, missing, passedFirst) => {
          const run = runKind === 'absent' ? null : passingRun({
            tries, discards, failed: runKind === 'failed', counterexample: runKind === 'failed' ? '[1]' : null,
            boundaries: { declared: [0, 1], produced: [0, 1].slice(missing) },
          });
          const d = decideResult({
            tier, run, passedFirst,
            ...(reach !== undefined ? { reach: { value: reach } } : {}),
            ...(bite !== undefined ? { bite: { value: bite, inScope: true } } : {}),
          });
          if (runKind === 'failed') expect(d.result).toBe('falsified');
          if (d.result === 'held') {
            const b = TIER_BUDGETS[tier];
            expect(run && !run.failed).toBe(true);
            expect(reach === undefined || reach >= b.reachThreshold).toBe(true);
            expect(tries + discards === 0 || discards / (tries + discards) <= b.discardCeiling).toBe(true);
            expect(tier === 'lite' || bite === undefined || bite >= 0.7).toBe(true);
            expect(missing).toBe(0);
            expect(passedFirst).not.toBe(true);
          }
        },
      ),
    );
  });
});
