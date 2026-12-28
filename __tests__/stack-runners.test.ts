/**
 * STACK-RUN-DOC — stack runners declare their lanes (REQ-STACK-001) and
 * `specship stack test` runs the test lane with the VERIFY_RESULT contract
 * (REQ-STACK-005). Tool calls go through a fake executor here; the real tools
 * run in stack-e2e.test.ts.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { detectStack } from '../src/stacks/registry';
import { STACK_RUNNERS, MAVEN_RUNNER } from '../src/stacks/runners';
import { countReportedTests, runStackTests, verifyMarkers, type Exec, type ExecResult } from '../src/stacks/run';

let dir: string;
const write = (rel: string, body = ''): void => {
  fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
  fs.writeFileSync(path.join(dir, rel), body, 'utf-8');
};
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stack-run-'));
});
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

const ok = (stdout = ''): ExecResult => ({ code: 0, stdout, stderr: '', notFound: false });
const fail = (stdout = ''): ExecResult => ({ code: 1, stdout, stderr: '', notFound: false });
const missing: ExecResult = { code: null, stdout: '', stderr: '', notFound: true };

/** A fake executor: the first rule whose prefix matches argv answers. */
function fakeExec(rules: Array<[string, (argv: string[]) => ExecResult]>, calls: string[][] = []): Exec {
  return (argv) => {
    calls.push(argv);
    const line = argv.join(' ');
    for (const [prefix, answer] of rules) if (line.startsWith(prefix)) return answer(argv);
    return ok();
  };
}

function reqStack001A1(): void {
  const stackOf = (files: string[], pkg?: object): string => {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir);
    for (const f of files) write(f);
    if (pkg) write('package.json', JSON.stringify(pkg));
    return detectStack(dir).runner?.id ?? 'none';
  };
  expect(stackOf(['pom.xml'])).toBe('maven');
  expect(stackOf(['go.mod'])).toBe('go');
  expect(stackOf(['pyproject.toml', 'tests/test_a.py'])).toBe('python');
  expect(stackOf(['requirements.txt', 'conftest.py'])).toBe('python');
  expect(stackOf(['setup.cfg', 'test/test_a.py'])).toBe('python');
  expect(stackOf(['pyproject.toml'])).toBe('none'); // no tests to run
  expect(stackOf([], { devDependencies: { vitest: '3.0.0' } })).toBe('node');
  expect(stackOf([], { scripts: { test: 'jest --ci' } })).toBe('node');
  expect(stackOf([], { dependencies: { react: '19.0.0' } })).toBe('none');
}

function reqStack001A2(): void {
  const formats = Object.fromEntries(STACK_RUNNERS.map((r) => [r.id, r.report.format]));
  expect(formats).toEqual({ maven: 'junit-xml', go: 'go-test-json', python: 'junit-xml', node: 'vitest-json' });
  for (const r of STACK_RUNNERS) {
    expect(r.report.name, r.id).toMatch(/^test-report/);
    expect(['file', 'stdout', 'dir']).toContain(r.report.via);
  }
  expect(MAVEN_RUNNER.lanes.test.output).toBe('target/surefire-reports');
}

function reqStack001A3(): void {
  for (const r of STACK_RUNNERS) {
    expect(r.lanes.mutation.tier, `${r.id} mutation`).toBe('full');
    expect(r.lanes.test.tier, `${r.id} test`).toBe('lite');
    for (const lane of ['lint', 'test', 'coverage', 'mutation'] as const) expect(r.lanes[lane].argv.length).toBeGreaterThan(0);
  }
  expect(MAVEN_RUNNER.lanes.mutation.tools).toEqual(['PIT']);
  expect(MAVEN_RUNNER.lanes.coverage.tools).toEqual(['JaCoCo']);
  expect(MAVEN_RUNNER.lanes.test.tools).toContain('Surefire');
}

function reqStack001A4(): void {
  write('pom.xml');
  write('package.json', JSON.stringify({ devDependencies: { vitest: '3.0.0' } }));
  write('go.mod');
  const d = detectStack(dir);
  expect(d.runner?.id).toBe('maven');
  expect(d.alsoMatched.map((r) => r.id)).toEqual(['go', 'node']);
  fs.rmSync(path.join(dir, 'pom.xml'));
  fs.rmSync(path.join(dir, 'go.mod'));
  fs.rmSync(path.join(dir, 'package.json'));
  expect(detectStack(dir)).toEqual({ runner: null, alsoMatched: [] });
}

function reqStack005A4(): void {
  const art = path.join(dir, 'artifacts');
  // Go: a stream with only package lines holds no test.
  write('go.mod', 'module example.com/x\n');
  const none = runStackTests({ projectRoot: dir, artifactsDir: art, exec: fakeExec([['go test -json', () => fail('{"Action":"output","Package":"example.com/x","Output":"no test files\\n"}\n')]]) });
  expect(none.result).toBe('skipped');
  expect(none.noTests).toBe(true);
  expect(none.reason).toBe('the test run found no tests');
  expect(verifyMarkers(none).at(-1)).toBe('VERIFY_RESULT=skipped');
  expect(countReportedTests(none.reportPath!, 'go-test-json')).toBe(0);
  // A stream with a test still counts as a run.
  const one = runStackTests({ projectRoot: dir, artifactsDir: art, exec: fakeExec([['go test -json', () => fail('{"Action":"fail","Package":"example.com/x","Test":"TestA"}\n')]]) });
  expect(one.result).toBe('ran-and-failed');
  // JUnit directory with no testcase, and vitest JSON with zero tests.
  const xmlDir = path.join(dir, 'xml');
  fs.mkdirSync(xmlDir, { recursive: true });
  fs.writeFileSync(path.join(xmlDir, 'TEST-a.xml'), '<testsuite tests="0"></testsuite>');
  expect(countReportedTests(xmlDir, 'junit-xml')).toBe(0);
  const vj = path.join(dir, 'v.json');
  fs.writeFileSync(vj, JSON.stringify({ numTotalTests: 0, numTotalTestSuites: 0, testResults: [] }));
  expect(countReportedTests(vj, 'vitest-json')).toBe(0);
  // A test file that cannot import its target yet is a failing suite, not "no tests".
  fs.writeFileSync(vj, JSON.stringify({ numTotalTests: 0, numTotalTestSuites: 1, numFailedTestSuites: 1 }));
  expect(countReportedTests(vj, 'vitest-json')).toBe(1);
  // Zero tests but a failure marker is a failure, decided by the exit code.
  const goPanic = path.join(dir, 'panic.jsonl');
  fs.writeFileSync(goPanic, '{"Action":"output","Package":"p","Output":"panic: boom\\n"}\n{"Action":"fail","Package":"p"}\n');
  expect(countReportedTests(goPanic, 'go-test-json')).toBeNull();
  fs.writeFileSync(path.join(xmlDir, 'TEST-a.xml'), '<testsuite tests="0" errors="1"><error message="init"/></testsuite>');
  expect(countReportedTests(xmlDir, 'junit-xml')).toBeNull();
  fs.writeFileSync(vj, JSON.stringify({ numTotalTests: 0, numTotalTestSuites: 0, numRuntimeErrorTestSuites: 1 }));
  expect(countReportedTests(vj, 'vitest-json')).toBeNull();
  fs.writeFileSync(vj, 'not json');
  expect(countReportedTests(vj, 'vitest-json')).toBeNull();
  fs.rmSync(path.join(dir, 'go.mod'));
}

function reqStack005A1(): void {
  // Go: the stream on stdout becomes the report.
  write('go.mod', 'module example.com/x\n');
  const stream = '{"Action":"pass","Package":"example.com/x","Test":"TestA"}\n';
  const art = path.join(dir, 'artifacts');
  const passed = runStackTests({ projectRoot: dir, artifactsDir: art, exec: fakeExec([['go test -json', () => ok(stream)]]) });
  expect(passed.result).toBe('ran-and-passed');
  expect(passed.reportPath).toBe(path.join(art, 'test-report.jsonl'));
  expect(fs.readFileSync(passed.reportPath!, 'utf8')).toBe(stream);
  const markers = verifyMarkers(passed, 'abc123');
  expect(markers).toContain('VERIFY_RESULT=ran-and-passed');
  expect(markers.some((l) => l.startsWith(`VERIFY_REPORT=${passed.reportPath} `) && l.includes('--commit abc123'))).toBe(true);

  const failed = runStackTests({ projectRoot: dir, artifactsDir: art, exec: fakeExec([['go test -json', () => fail(stream)]]) });
  expect(failed.result).toBe('ran-and-failed');
  expect(verifyMarkers(failed).at(-1)).toBe('VERIFY_RESULT=ran-and-failed');

  // Maven: Surefire's directory is copied out of target/.
  fs.rmSync(path.join(dir, 'go.mod'));
  write('pom.xml');
  const mvn = runStackTests({
    projectRoot: dir,
    artifactsDir: art,
    exec: fakeExec([
      ['mvn -B test', () => {
        write('target/surefire-reports/TEST-a.xml', '<testsuite><testcase classname="A" name="t"/></testsuite>');
        write('target/surefire-reports/a.txt', 'summary');
        return ok();
      }],
    ]),
  });
  expect(mvn.result).toBe('ran-and-passed');
  expect(fs.readdirSync(mvn.reportPath!)).toEqual(['TEST-a.xml']);

  // No runner: skipped, and the markers say the tests did not run.
  fs.rmSync(path.join(dir, 'pom.xml'));
  const none = runStackTests({ projectRoot: dir, artifactsDir: art, exec: fakeExec([]) });
  expect(none).toMatchObject({ result: 'skipped', stack: 'none' });
  expect(verifyMarkers(none).join('\n')).toMatch(/did NOT run[\s\S]*VERIFY_RESULT=skipped$/);
}

function reqStack005A2(): void {
  const art = path.join(dir, 'artifacts');
  write('pom.xml');
  expect(runStackTests({ projectRoot: dir, artifactsDir: art, exec: fakeExec([['mvn', () => missing]]) })).toMatchObject({
    result: 'env-failed',
    reason: expect.stringMatching(/Maven/),
  });
  // Maven present but unable to start (a broken install still prints --version).
  expect(
    runStackTests({ projectRoot: dir, artifactsDir: art, exec: fakeExec([['mvn -B -q validate', () => fail('NoClassDefFoundError')]]) })
  ).toMatchObject({ result: 'env-failed', reason: expect.stringMatching(/mvn validate failed/) });
  // A compile break is build-failed, never a test failure — and the tests never run.
  const calls: string[][] = [];
  const broken = runStackTests({
    projectRoot: dir,
    artifactsDir: art,
    exec: fakeExec([['mvn -B -q test-compile', () => fail('[ERROR] cannot find symbol')]], calls),
  });
  expect(broken.result).toBe('build-failed');
  expect(calls.some((c) => c.join(' ') === 'mvn -B test')).toBe(false);

  fs.rmSync(path.join(dir, 'pom.xml'));
  write('pyproject.toml');
  write('tests/test_a.py');
  expect(
    runStackTests({ projectRoot: dir, artifactsDir: art, exec: fakeExec([['python3 -c import pytest', () => fail()]]) }).result
  ).toBe('env-failed');
  expect(
    runStackTests({ projectRoot: dir, artifactsDir: art, exec: fakeExec([['python3', () => missing], ['python', () => missing]]) })
  ).toMatchObject({ result: 'env-failed', reason: 'Python is not installed' });
}

function reqStack005A3(): void {
  for (const wf of ['spec-implement', 'spec-fix', 'spec-verify']) {
    const yaml = fs.readFileSync(path.join(__dirname, '..', 'src', 'workflows', 'defaults', `${wf}.yaml`), 'utf8');
    expect(yaml, wf).toMatch(/\$SS stack test --path \./);
    // The verify step no longer branches per stack itself.
    const verifyStep = yaml.slice(yaml.search(/- id: (verify|run_tests)\n/), yaml.indexOf('- id: route_verify'));
    expect(verifyStep, wf).not.toMatch(/Cargo\.toml|pyproject\.toml|python -m pytest|npm test/);
  }
}

describe('STACK-RUN-DOC — stack runners', () => {
  it('REQ-STACK-001.A1: each stack is detected from its root files', reqStack001A1);
  it('REQ-STACK-001.A2: each runner names its report format and location', reqStack001A2);
  it('REQ-STACK-001.A3: mutation is full-tier only; Maven names PIT, JaCoCo, Surefire', reqStack001A3);
  it('REQ-STACK-001.A4: precedence picks one stack and lists the others; nothing matched is none', reqStack001A4);
  it('REQ-STACK-005.A4: a run that found no tests is skipped, never a test failure', reqStack005A4);
  it('REQ-STACK-005.A1: stack test prints the VERIFY markers and leaves the report', reqStack005A1);
  it('REQ-STACK-005.A2: a missing tool is env-failed and a compile break build-failed', reqStack005A2);
  it('REQ-STACK-005.A3: the bundled verify steps delegate to stack test', reqStack005A3);
});
