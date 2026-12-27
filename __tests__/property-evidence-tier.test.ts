/**
 * PEVID-DOC REQ-PEVID-005 … 008 — the lite and full tiers, fail-first, pins
 * and survivors. The lanes run through an injected executor that writes each
 * tool's real report format, so every stack is exercised without its
 * toolchain; the CLI cases run the built binary on a real vitest project.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execFileSync, spawnSync } from 'child_process';
import { describe, expect, it } from 'vitest';
import * as YAML from 'yaml';
import SpecShip from '../src';
import type { CodeSymbol, PropertyCodeView } from '../src/properties/code-view';
import { formatEvidence, survivorWork } from '../src/properties/evidence/format';
import type { EvidenceExec, EvidenceExecResult } from '../src/properties/evidence/lane';
import { pinCounterexample, pinSnippet, pinsPath } from '../src/properties/evidence/pins';
import { evidencePassed, runPropertyEvidence, type EvidenceReport, type PropertyEvidence } from '../src/properties/evidence/tier';

const ROOT = path.join(__dirname, '..');
const BIN = path.join(ROOT, 'dist', 'bin', 'specship.js');

function tmp(prefix: string): string {
  return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
}

function write(dir: string, files: Record<string, string>): void {
  for (const [rel, body] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), body);
  }
}

function specWith(reqs: Array<{ id: string; props: Array<{ n: number; target: string; inputs?: string }> }>): string {
  const body = reqs
    .map(
      (r) => `<!-- id: ${r.id} -->
## ${r.id} MUST hold

## Acceptance
<!-- id: ${r.id}.A1 -->
- It holds.

## Properties
${r.props
  .map(
    (p) => `<!-- id: ${r.id}.P${p.n} -->
- Property ${p.n} holds.
  kind: invariant
  target: ${p.target}
  inputs: ${p.inputs ?? 'n 1..5'}
  oracle: ok(n) == true
  covers: A1`,
  )
  .join('\n')}
`,
    )
    .join('\n');
  return `---\nid: T-DOC\ntitle: Tier fixture\n---\n\n<!-- id: T-DOC -->\n# Tier fixture\n\n${body}`;
}

const ok = (over: Partial<EvidenceExecResult> = {}): EvidenceExecResult => ({ code: 0, stdout: '', stderr: '', notFound: false, timedOut: false, ...over });

/** A code view that knows fixed line ranges. */
function viewOf(ranges: Record<string, [number, number]>): PropertyCodeView {
  return {
    findSymbols(filePath, name) {
      const r = ranges[`${filePath}:${name}`];
      return r ? [{ id: name, name, qualifiedName: name, filePath, kind: 'function', startLine: r[0], endLine: r[1] } as CodeSymbol] : [];
    },
    symbolSource: () => '',
    siblingNames: () => [],
    callers: () => [],
    callees: () => [],
  };
}

interface FcScenario {
  failed?: boolean;
  discards?: number;
  covered?: boolean;
}

/**
 * A fake vitest: reads the generated setup's tries/seed, and for the property
 * named by `-t` writes a fast-check record, a vitest JSON report and an
 * Istanbul coverage map, as the real tools do.
 */
function fakeVitest(dir: string, scenarios: Record<string, FcScenario>, calls: string[][]): EvidenceExec {
  return (argv) => {
    calls.push(argv);
    const work = path.join(dir, '.specship', 'property-evidence', 'run');
    const cfg = JSON.parse(fs.readFileSync(path.join(work, 'fast-check-setup.mjs'), 'utf-8').match(/const CFG = (.*);/)![1]!) as { tries: number; seed: number; logPath: string };
    const filter = argv[argv.indexOf('-t') + 1]!.replace(/\\/g, '');
    const s = scenarios[filter] ?? {};
    const title = `${filter}: property`;
    fs.appendFileSync(cfg.logPath, `${JSON.stringify({ test: title, tries: s.failed ? 3 : cfg.tries, discards: s.discards ?? 0, seed: cfg.seed, path: s.failed ? '2:0' : null, failed: !!s.failed, counterexample: s.failed ? '[7]' : null, shrinks: s.failed ? 2 : 0 })}\n`);
    const out = argv.find((a) => a.startsWith('--outputFile.json='))!.split('=')[1]!;
    fs.writeFileSync(out, JSON.stringify({ testResults: [{ assertionResults: [{ title, fullName: title, status: s.failed ? 'failed' : 'passed', failureMessages: s.failed ? ['Error: Property failed after 3 tests'] : [] }] }] }));
    const covDir = argv.find((a) => a.startsWith('--coverage.reportsDirectory='))?.split('=')[1];
    if (covDir) {
      fs.mkdirSync(covDir, { recursive: true });
      const target = path.join(dir, argv.find((a) => a.startsWith('--coverage.include='))!.split('=')[1]!);
      fs.writeFileSync(path.join(covDir, 'coverage-final.json'), JSON.stringify({
        [target]: { path: target, statementMap: { '0': { start: { line: 2 } } }, s: { '0': s.covered === false ? 0 : 5 }, fnMap: {}, f: {}, branchMap: { '0': { locations: [{ start: { line: 2 } }, { start: { line: 3 } }] } }, b: { '0': s.covered === false ? [0, 0] : [3, 2] } },
      }));
    }
    return ok({ code: s.failed ? 1 : 0 });
  };
}

function nodeProject(reqs: Parameters<typeof specWith>[0], extra: Record<string, string> = {}): string {
  const dir = tmp('pevid-tier-');
  const ids = reqs.flatMap((r) => r.props.map((p) => `${r.id}.P${p.n}`));
  write(dir, {
    'package.json': JSON.stringify({ name: 't', private: true, devDependencies: { vitest: '*' } }),
    'src/calc.ts': 'export function calc(n: number): number {\n  if (n > 2) {\n    return n;\n  }\n  return 0;\n}\nexport function other(n: number): number { return n; }\n',
    '__tests__/calc.test.ts': ids.map((id) => `it('${id}: property', () => {});`).join('\n'),
    'specs/t.md': specWith(reqs),
    ...extra,
  });
  // The lane looks up the coverage provider from the project, as on a real one.
  fs.symlinkSync(path.join(ROOT, 'node_modules'), path.join(dir, 'node_modules'), 'dir');
  return dir;
}

const VIEW = viewOf({ 'src/calc.ts:calc': [1, 6], 'src/calc.ts:other': [7, 7] });
const get = (r: EvidenceReport, id: string): PropertyEvidence => r.properties.find((p) => p.propertyId === id)!;

describe('REQ-PEVID-005 — specship evidence runs the lite tier', () => {
  it('REQ-PEVID-005.A1: each property test runs alone, filtered to its test, with coverage scoped to its target', function reqPevid005A1() {
    const dir = nodeProject([{ id: 'REQ-T-001', props: [{ n: 1, target: 'src/calc.ts:calc' }, { n: 2, target: 'src/calc.ts:other' }] }]);
    try {
      const calls: string[][] = [];
      const r = runPropertyEvidence({ projectRoot: dir, tier: 'lite', requirementIds: ['REQ-T-001'], exec: fakeVitest(dir, { 'REQ-T-001.P2': { covered: false } }, calls), codeView: VIEW, seed: 7 });
      expect(calls).toHaveLength(2);
      expect(calls[0]).toEqual(expect.arrayContaining(['__tests__/calc.test.ts', '-t', 'REQ-T-001\\.P1', '--coverage.include=src/calc.ts']));
      expect(calls[1]).toEqual(expect.arrayContaining(['-t', 'REQ-T-001\\.P2']));
      expect(get(r, 'REQ-T-001.P1')).toMatchObject({ result: 'held', reach: { value: 1, basis: 'branch' }, run: { tries: 100, seed: '7' } });
      expect(get(r, 'REQ-T-001.P2').result).toBe('vacuous');
      expect(fs.existsSync(path.join(dir, r.recordPath))).toBe(true);
      expect(() => runPropertyEvidence({ projectRoot: dir, tier: 'lite', requirementIds: ['REQ-NOPE-404'], exec: fakeVitest(dir, {}, []) })).toThrow(/REQ-NOPE-404/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('REQ-PEVID-005.A2: properties not started before the time limit are unrun, and the elapsed time is reported', function reqPevid005A2() {
    const dir = nodeProject([{ id: 'REQ-T-001', props: [{ n: 1, target: 'src/calc.ts:calc' }, { n: 2, target: 'src/calc.ts:calc' }] }]);
    try {
      const inner = fakeVitest(dir, {}, []);
      const slow: EvidenceExec = (argv, cwd, o) => {
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1_000);
        return inner(argv, cwd, o);
      };
      // The limit counts from the tier's start, so setup (index, harvest) uses
      // part of it: 500 ms leaves setup ample room under a loaded full-suite
      // run, while one 1 s property run still overshoots it.
      const r = runPropertyEvidence({ projectRoot: dir, tier: 'lite', requirementIds: ['REQ-T-001'], exec: slow, codeView: VIEW, timeLimitMs: 500 });
      expect(get(r, 'REQ-T-001.P1').result).toBe('held');
      expect(get(r, 'REQ-T-001.P2')).toMatchObject({ result: 'unrun', reasons: ['time limit: the lite tier stopped before this property ran'] });
      expect(r.elapsedMs).toBeGreaterThanOrEqual(1_000);
      expect(formatEvidence(r)).toMatch(/\d+\.\ds of \d+s/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('REQ-PEVID-005.A3: the marker is the worst result, none for a waived requirement, and only held or none pass', function reqPevid005A3() {
    const dir = nodeProject(
      [{ id: 'REQ-T-001', props: [{ n: 1, target: 'src/calc.ts:calc' }, { n: 2, target: 'src/calc.ts:calc' }, { n: 3, target: 'src/calc.ts:calc' }] }],
      { 'specs/w.md': '---\nid: W-DOC\ntitle: W\n---\n\n<!-- id: W-DOC -->\n# W\n\n<!-- id: REQ-W-001 -->\n## Waived MUST pass\n\nproperties: none — copy change\n\n## Acceptance\n<!-- id: REQ-W-001.A1 -->\n- Copy.\n' },
    );
    try {
      const run = (sc: Record<string, FcScenario>): EvidenceReport =>
        runPropertyEvidence({ projectRoot: dir, tier: 'lite', requirementIds: ['REQ-T-001'], exec: fakeVitest(dir, sc, []), codeView: VIEW });
      const held = run({});
      expect(formatEvidence(held)).toMatch(/PROPERTY_EVIDENCE_RESULT=held$/);
      expect(evidencePassed(held)).toBe(true);
      const mixed = run({ 'REQ-T-001.P1': { discards: 900 }, 'REQ-T-001.P2': { failed: true } });
      expect(mixed.result).toBe('falsified');
      expect(evidencePassed(mixed)).toBe(false);
      expect(run({ 'REQ-T-001.P1': { discards: 900 } }).result).toBe('vacuous');
      const none = runPropertyEvidence({ projectRoot: dir, tier: 'lite', requirementIds: ['REQ-W-001'], exec: fakeVitest(dir, {}, []) });
      expect(none.result).toBe('none');
      expect(formatEvidence(none)).toMatch(/PROPERTY_EVIDENCE_RESULT=none$/);
      expect(evidencePassed(none)).toBe(true);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('REQ-PEVID-005.A4: the Java, Python and Go lanes run their tool with the lite budget and read its reports; a missing tool is unrun', function reqPevid005A4() {
    const cases: Array<{ stack: string; files: Record<string, string>; target: string; range: [number, number]; check: (argv: string[], dir: string) => void; report: (argv: string[], dir: string) => string }> = [
      {
        stack: 'maven',
        files: { 'pom.xml': '<project/>', 'src/main/java/com/acme/Fee.java': 'class Fee {}', 'src/test/java/com/acme/FeeProperties.java': 'class FeeProperties { void reqT001P1() {} }' },
        target: 'src/main/java/com/acme/Fee.java:Fee.fee',
        range: [3, 8],
        check: (argv) => expect(argv).toEqual(expect.arrayContaining(['-Dtest=com.acme.FeeProperties#reqT001P1', '-Djqwik.tries.default=100'])),
        report: (_argv, dir) => {
          write(dir, {
            'target/surefire-reports/TEST-com.acme.FeeProperties.xml': '<testsuite name="com.acme.FeeProperties"><testcase name="reqT001P1" classname="com.acme.FeeProperties"><system-out><![CDATA[tries = 100 | # of calls\nchecks = 100 | # not rejected\nseed = 5 | seed\n]]></system-out></testcase></testsuite>',
            'target/site/jacoco/jacoco.xml': '<report name="x"><package name="com/acme"><sourcefile name="Fee.java"><line nr="4" mi="0" ci="2" mb="0" cb="2"/></sourcefile></package></report>',
          });
          return '';
        },
      },
      {
        stack: 'python',
        files: { 'pyproject.toml': '[project]\nname="x"\n', 'tests/test_fee.py': 'def test_req_t_001_p1(): pass\n', 'fee.py': 'def fee(a): return a\n' },
        target: 'fee.py:fee',
        range: [1, 1],
        check: (argv, dir) => {
          expect(argv).toEqual(expect.arrayContaining(['tests/test_fee.py::test_req_t_001_p1', '-p', 'specship_hypothesis_profile', '--hypothesis-show-statistics']));
          expect(fs.readFileSync(path.join(dir, '.specship/property-evidence/run/specship_hypothesis_profile.py'), 'utf-8')).toContain('max_examples=100');
        },
        report: (argv, dir) => {
          const junit = argv.find((a) => a.startsWith('--junitxml='))!.split('=')[1]!;
          const cov = argv.find((a) => a.startsWith('--cov-report=xml:'))!.slice('--cov-report=xml:'.length);
          fs.writeFileSync(junit, '<testsuites><testsuite name="pytest"><testcase classname="tests.test_fee" name="test_req_t_001_p1"/></testsuite></testsuites>');
          fs.writeFileSync(cov, `<coverage><sources><source>${dir}</source></sources><packages><package><classes><class filename="fee.py"><lines><line number="1" hits="1"/></lines></class></classes></package></packages></coverage>`);
          return 'tests/test_fee.py::test_req_t_001_p1:\n  - during generate phase (0.1 seconds):\n    - 100 passing examples, 0 failing examples, 3 invalid examples\n';
        },
      },
      {
        stack: 'go',
        files: { 'go.mod': 'module example.com/shop\n', 'billing/fee.go': 'package billing\n', 'billing/fee_test.go': 'package billing\nfunc TestReqT001P1(t *testing.T) {}\n' },
        target: 'billing/fee.go:Fee',
        range: [3, 5],
        check: (argv) => expect(argv).toEqual(expect.arrayContaining(['-run', '^TestReqT001P1$', './billing', '-rapid.checks=100'])),
        report: (argv) => {
          const cover = argv.find((a) => a.startsWith('-coverprofile='))!.split('=')[1]!;
          fs.writeFileSync(cover, 'mode: set\nexample.com/shop/billing/fee.go:3.20,5.2 2 1\n');
          return [
            { Action: 'output', Package: 'example.com/shop/billing', Test: 'TestReqT001P1', Output: '    fee_test.go:3: [rapid] OK, passed 100 tests (1ms)\n' },
            { Action: 'pass', Package: 'example.com/shop/billing', Test: 'TestReqT001P1' },
          ].map((e) => JSON.stringify(e)).join('\n');
        },
      },
    ];
    for (const c of cases) {
      const dir = tmp(`pevid-${c.stack}-`);
      try {
        write(dir, { ...c.files, 'specs/t.md': specWith([{ id: 'REQ-T-001', props: [{ n: 1, target: c.target }] }]) });
        const [file, sym] = [c.target.slice(0, c.target.lastIndexOf(':')), c.target.slice(c.target.lastIndexOf(':') + 1)];
        const view = viewOf({ [`${file}:${sym}`]: c.range });
        const exec: EvidenceExec = (argv) => {
          c.check(argv, dir);
          return ok({ stdout: c.report(argv, dir) });
        };
        const r = runPropertyEvidence({ projectRoot: dir, tier: 'lite', requirementIds: ['REQ-T-001'], exec, codeView: view });
        expect(r.stack).toBe(c.stack);
        expect(get(r, 'REQ-T-001.P1'), `${c.stack}: ${formatEvidence(r)}`).toMatchObject({ result: 'held', reach: { value: 1 } });
        expect(get(r, 'REQ-T-001.P1').run!.tries).toBe(100);
        const missing = runPropertyEvidence({ projectRoot: dir, tier: 'lite', requirementIds: ['REQ-T-001'], exec: () => ok({ code: null, notFound: true }), codeView: view });
        expect(get(missing, 'REQ-T-001.P1').result).toBe('unrun');
        expect(get(missing, 'REQ-T-001.P1').reasons[0]).toMatch(/not installed/);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  it('REQ-PEVID-005.A5: spec-implement runs specship evidence after verify, and link waits for it', function reqPevid005A5() {
    const wf = YAML.parse(fs.readFileSync(path.join(ROOT, 'src/workflows/defaults/spec-implement.yaml'), 'utf-8')) as { nodes: Array<{ id: string; depends_on?: string[]; bash?: string }> };
    const node = wf.nodes.find((n) => n.id === 'property_evidence')!;
    expect(node.depends_on).toEqual(['route_verify']);
    expect(node.bash).toContain('$SS evidence $INPUT.SPEC_ID --path .');
    expect(wf.nodes.find((n) => n.id === 'link')!.depends_on).toContain('property_evidence');
  });
});

describe('REQ-PEVID-006 — a property that passes before the code exists is vacuous', () => {
  it('REQ-PEVID-006.A1: --fail-first records each outcome; a recorded pass is vacuous later, a recorded failure is not', function reqPevid006A1() {
    const dir = nodeProject([{ id: 'REQ-T-001', props: [{ n: 1, target: 'src/calc.ts:calc' }, { n: 2, target: 'src/calc.ts:calc' }] }]);
    try {
      const first = runPropertyEvidence({ projectRoot: dir, tier: 'lite', requirementIds: ['REQ-T-001'], failFirst: true, exec: fakeVitest(dir, { 'REQ-T-001.P2': { failed: true } }, []), codeView: VIEW });
      expect(get(first, 'REQ-T-001.P1')).toMatchObject({ result: 'vacuous', passedFirst: true, reasons: ['passed before the code existed'] });
      expect(get(first, 'REQ-T-001.P2').passedFirst).toBe(false);
      expect(formatEvidence(first)).toMatch(/PROPERTY_FAIL_FIRST=vacuous$/);
      expect(evidencePassed(first)).toBe(false);
      expect(fs.existsSync(pinsPath(dir, 'REQ-T-001'))).toBe(false); // nothing pinned before the code exists

      const later = runPropertyEvidence({ projectRoot: dir, tier: 'lite', requirementIds: ['REQ-T-001'], exec: fakeVitest(dir, {}, []), codeView: VIEW });
      expect(get(later, 'REQ-T-001.P1')).toMatchObject({ result: 'vacuous', reasons: ['passed before the code existed'] });
      expect(get(later, 'REQ-T-001.P2').result).toBe('held');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('REQ-PEVID-006.A2: a record whose test file changed since is ignored', function reqPevid006A2() {
    const dir = nodeProject([{ id: 'REQ-T-001', props: [{ n: 1, target: 'src/calc.ts:calc' }] }]);
    try {
      runPropertyEvidence({ projectRoot: dir, tier: 'lite', requirementIds: ['REQ-T-001'], failFirst: true, exec: fakeVitest(dir, {}, []), codeView: VIEW });
      fs.appendFileSync(path.join(dir, '__tests__/calc.test.ts'), '\n// strengthened oracle\n');
      const later = runPropertyEvidence({ projectRoot: dir, tier: 'lite', requirementIds: ['REQ-T-001'], exec: fakeVitest(dir, {}, []), codeView: VIEW });
      expect(get(later, 'REQ-T-001.P1')).toMatchObject({ result: 'held', passedFirst: null });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

const STRYKER = (killedByP1: number, total: number): string =>
  JSON.stringify({
    schemaVersion: '2',
    files: {
      'src/calc.ts': {
        language: 'typescript',
        source: 'export function calc(n: number): number {\n  if (n > 2) {\n    return n;\n  }\n  return 0;\n}\n',
        mutants: Array.from({ length: total }, (_, i) => ({
          id: String(i + 1), mutatorName: 'ConditionalExpression', replacement: i % 2 ? 'true' : 'false',
          location: { start: { line: 2, column: 7 }, end: { line: 2, column: 12 } },
          status: i < killedByP1 ? 'Killed' : 'Survived', ...(i < killedByP1 ? { killedBy: ['p1'] } : {}),
        })),
      },
    },
    testFiles: { '__tests__/calc.test.ts': { tests: [{ id: 'p1', name: 'REQ-T-001.P1: property' }] } },
  });

describe('REQ-PEVID-007 — check --full runs the full tier', () => {
  const twoReqs = [
    { id: 'REQ-T-001', props: [{ n: 1, target: 'src/calc.ts:calc' }] },
    { id: 'REQ-T-002', props: [{ n: 1, target: 'src/other.ts:other' }] },
  ];
  const extra = { 'src/other.ts': 'export function other(n: number): number { return n; }\n', '__tests__/other.test.ts': "it('REQ-T-002.P1: property', () => {});\n" };
  const view = viewOf({ 'src/calc.ts:calc': [1, 6], 'src/other.ts:other': [1, 3] });

  it('REQ-PEVID-007.A1: every property in the repo runs with 1,000 tries; nightly with 10,000 and a recorded random seed', function reqPevid007A1() {
    const dir = nodeProject(twoReqs, extra);
    try {
      const full = runPropertyEvidence({ projectRoot: dir, tier: 'full', exec: fakeVitest(dir, {}, []), codeView: view, mutationReport: 'none.json' });
      expect(full.properties.map((p) => p.propertyId)).toEqual(['REQ-T-001.P1', 'REQ-T-002.P1']);
      expect(full.properties.every((p) => p.run?.tries === 1000)).toBe(true);
      const nightly = runPropertyEvidence({ projectRoot: dir, tier: 'nightly', exec: fakeVitest(dir, {}, []), codeView: view, mutationReport: 'none.json' });
      expect(nightly.tries).toBe(10_000);
      expect(nightly.properties[0]!.run!.seed).toBe(String(nightly.seed));
      const saved = JSON.parse(fs.readFileSync(path.join(dir, nightly.recordPath), 'utf-8')) as EvidenceReport;
      expect(saved.seed).toBe(nightly.seed);
      expect(formatEvidence(nightly)).toContain('(random, recorded)');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('REQ-PEVID-007.A2: bite is measured for targets changed since the base (all with nightly), from the report or the mutation lane', function reqPevid007A2() {
    const dir = nodeProject(twoReqs, { ...extra, 'given.json': STRYKER(4, 4) });
    try {
      const calls: string[][] = [];
      const inner = fakeVitest(dir, {}, calls);
      const exec: EvidenceExec = (argv, cwd, o) => {
        if (argv.includes('stryker')) {
          calls.push(argv);
          expect(o?.timeoutMs).toBe(600_000);
          write(dir, { 'reports/mutation/mutation.json': STRYKER(4, 4) });
          return ok();
        }
        return inner(argv, cwd, o);
      };
      const full = runPropertyEvidence({ projectRoot: dir, tier: 'full', changedFiles: ['src/calc.ts'], exec, codeView: view });
      expect(calls.some((c) => c.includes('stryker'))).toBe(true);
      expect(get(full, 'REQ-T-001.P1')).toMatchObject({ result: 'held', bite: { value: 1, killed: 4, inScope: true } });
      expect(get(full, 'REQ-T-002.P1')).toMatchObject({ result: 'held', bite: null });
      const given = runPropertyEvidence({ projectRoot: dir, tier: 'nightly', exec: inner, codeView: view, mutationReport: 'given.json' });
      expect(given.mutation!.reportPath).toBe('given.json');
      expect(get(given, 'REQ-T-002.P1').bite).toMatchObject({ inScope: true, value: null });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('REQ-PEVID-007.A3: when the mutation report cannot be produced, in-scope properties are unrun', function reqPevid007A3() {
    const dir = nodeProject(twoReqs, extra);
    try {
      const inner = fakeVitest(dir, {}, []);
      const exec: EvidenceExec = (argv, cwd, o) => (argv.includes('stryker') ? ok({ code: null, notFound: true }) : inner(argv, cwd, o));
      const full = runPropertyEvidence({ projectRoot: dir, tier: 'full', changedFiles: ['src/calc.ts'], exec, codeView: view });
      expect(get(full, 'REQ-T-001.P1')).toMatchObject({ result: 'unrun' });
      expect(get(full, 'REQ-T-001.P1').reasons[0]).toMatch(/^bite not measured: npx could not be started/);
      expect(get(full, 'REQ-T-002.P1').result).toBe('held');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  const haveTools = fs.existsSync(BIN) && ['vitest', 'fast-check', '@vitest/coverage-v8'].every((p) => fs.existsSync(path.join(ROOT, 'node_modules', p)));

  it.skipIf(!haveTools)('REQ-PEVID-007.A4: check --full exits non-zero unless every property held, and its JSON carries the evidence (evidence too)', async function reqPevid007A4() {
    const dir = tmp('pevid-cli-');
    try {
      write(dir, {
        'package.json': JSON.stringify({ name: 'c', private: true, type: 'module', devDependencies: { vitest: '*' } }),
        'src/calc.ts': 'export function calc(n: number): number {\n  if (n > 2) {\n    return n;\n  }\n  return 0;\n}\n',
        '__tests__/calc.test.ts':
          "import { it } from 'vitest';\nimport fc from 'fast-check';\nimport { calc } from '../src/calc';\n" +
          "it('REQ-T-001.P1: property', () => { fc.assert(fc.property(fc.integer({ min: 1, max: 5 }), (n) => calc(n) >= 0)); });\n",
        'specs/t.md': specWith([{ id: 'REQ-T-001', props: [{ n: 1, target: 'src/calc.ts:calc' }] }]),
        'low.json': STRYKER(1, 4),
        'high.json': STRYKER(4, 4),
      });
      fs.symlinkSync(path.join(ROOT, 'node_modules'), path.join(dir, 'node_modules'), 'dir');
      execFileSync('git', ['init', '-q'], { cwd: dir });
      const cg = await SpecShip.init(dir);
      await cg.indexAll();
      cg.close();
      const cli = (...args: string[]) => spawnSync(process.execPath, [BIN, ...args], { cwd: dir, encoding: 'utf-8', timeout: 120_000 });

      const lite = cli('evidence', 'REQ-T-001', '--path', dir);
      expect(lite.status, lite.stderr).toBe(0);
      expect(lite.stdout).toMatch(/HELD\s+REQ-T-001\.P1/);
      expect(lite.stdout).toMatch(/PROPERTY_EVIDENCE_RESULT=held/);

      const low = cli('check', dir, '--nightly', '--json', '--mutation-report', 'low.json');
      expect(low.status).toBe(1);
      const j = JSON.parse(low.stdout) as { propertyEvidence: EvidenceReport };
      expect(j.propertyEvidence.properties[0]).toMatchObject({ propertyId: 'REQ-T-001.P1', result: 'vacuous', bite: { killed: 1, survived: 3 } });
      expect(j.propertyEvidence.properties[0]!.survivors).toHaveLength(3);

      const high = cli('check', dir, '--nightly', '--json', '--mutation-report', 'high.json');
      expect(high.status, high.stdout.slice(-2000)).toBe(0);
      expect((JSON.parse(high.stdout) as { propertyEvidence: EvidenceReport }).propertyEvidence.result).toBe('held');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 180_000);
});

describe('REQ-PEVID-008 — counterexamples are pinned and survivors handed back', () => {
  it('REQ-PEVID-008.A1: a falsified property is pinned with seed, path, input, commit and a replay snippet per framework', function reqPevid008A1() {
    const dir = nodeProject([{ id: 'REQ-T-001', props: [{ n: 1, target: 'src/calc.ts:calc' }] }]);
    try {
      const r = runPropertyEvidence({ projectRoot: dir, tier: 'lite', requirementIds: ['REQ-T-001'], exec: fakeVitest(dir, { 'REQ-T-001.P1': { failed: true } }, []), codeView: VIEW, seed: 99 });
      expect(get(r, 'REQ-T-001.P1').result).toBe('falsified');
      const doc = YAML.parse(fs.readFileSync(pinsPath(dir, 'REQ-T-001'), 'utf-8')) as { requirement: string; pins: Array<Record<string, unknown>> };
      expect(doc.requirement).toBe('REQ-T-001');
      expect(doc.pins[0]).toMatchObject({ property: 'REQ-T-001.P1', framework: 'fast-check', seed: '99', path: '2:0', counterexample: '[7]', commit: null });
      expect(doc.pins[0]!.snippet).toBe('fc.assert(property, { examples: [[7]] }); // replay: { seed: 99, path: "2:0", endOnFailure: true }');
      expect(pinSnippet('REQ-T-001.P1', 'jqwik', { seed: '4213', counterexample: 'amount=101' })).toBe('@Property(seed = "4213") // reqT001P1, shrunk sample: amount=101');
      expect(pinSnippet('REQ-T-001.P1', 'Hypothesis', { seed: '5', counterexample: 'test_req_t_001_p1(amount=100)' })).toBe('@example(amount=100)  # on test_req_t_001_p1; seed 5');
      expect(pinSnippet('REQ-T-001.P1', 'rapid', { seed: '881', counterexample: 'amount=100' })).toBe("go test -run '^TestReqT001P1$' -rapid.seed=881  # draws: amount=100");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('REQ-PEVID-008.A2: the same counterexample is pinned once and existing entries are kept', function reqPevid008A2() {
    const dir = tmp('pevid-pins-');
    try {
      const pin = { property: 'REQ-T-001.P1', framework: 'fast-check' as const, seed: '1', path: '0', counterexample: '[7]', commit: 'abc' };
      expect(pinCounterexample(dir, 'REQ-T-001', pin).added).toBe(true);
      expect(pinCounterexample(dir, 'REQ-T-001', pin).added).toBe(false);
      expect(pinCounterexample(dir, 'REQ-T-001', { ...pin, counterexample: '[8]' }).added).toBe(true);
      const doc = YAML.parse(fs.readFileSync(pinsPath(dir, 'REQ-T-001'), 'utf-8')) as { pins: unknown[]; note?: string };
      expect(doc.pins).toHaveLength(2);
      fs.writeFileSync(pinsPath(dir, 'REQ-T-001'), `note: kept\n${fs.readFileSync(pinsPath(dir, 'REQ-T-001'), 'utf-8')}`);
      pinCounterexample(dir, 'REQ-T-001', { ...pin, counterexample: '[9]' });
      const after = YAML.parse(fs.readFileSync(pinsPath(dir, 'REQ-T-001'), 'utf-8')) as { pins: Array<{ counterexample: string }>; note?: string };
      expect(after.note).toBe('kept');
      expect(after.pins.map((p) => p.counterexample)).toEqual(['[7]', '[8]', '[9]']);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('REQ-PEVID-008.A3: survivors come back as a SURVIVING_MUTANTS block of work', function reqPevid008A3() {
    const p = {
      propertyId: 'REQ-T-001.P1', target: 'src/calc.ts:calc',
      survivors: [{ file: 'src/calc.ts', line: 2, mutator: 'ConditionalExpression', original: 'n > 2', replacement: 'true', toolStatus: 'Survived', status: 'survived', killedBy: [] }],
    } as unknown as PropertyEvidence;
    const lines = survivorWork(p);
    expect(lines[0]).toBe('SURVIVING_MUTANTS_BEGIN REQ-T-001.P1');
    expect(lines[1]).toMatch(/strengthen the oracle, add a property, or pin an example test/);
    expect(lines[2]).toBe('- src/calc.ts:2 ConditionalExpression: `n > 2` → `true` (Survived)');
    expect(lines.at(-1)).toBe('SURVIVING_MUTANTS_END REQ-T-001.P1');
    expect(survivorWork({ ...p, survivors: [] })).toEqual([]);
  });
});
