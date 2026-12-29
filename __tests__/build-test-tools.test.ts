/**
 * BUILD-DOC REQ-BUILD-017/018: specship_yolo_mvn_test and
 * specship_yolo_gradle_test run the tests once and return a parsed result.
 *
 * The wrappers are small Node scripts standing in for mvnw / gradlew: they
 * record their arguments and write real JUnit XML reports where Surefire and
 * Gradle write them, honouring the test filter and module. One test runs real
 * Maven offline against the local repository when Maven and the plugins are
 * available, so the report reading is checked against real Surefire output.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execFileSync, spawnSync } from 'child_process';
import { ToolHandler } from '../src/mcp/tools';
import { denyMessageFor, redirectFor } from '../src/mcp/shell-redirects';
import { isModulePath, isTestFilter, summarizeTestReports } from '../src/build/test-results';

const POSIX = process.platform !== 'win32';
const T = 60_000;

let base: string;
let repo: string;
let origCwd: string;
const origEnv = { ...process.env };

beforeEach(() => {
  base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ss-btest-')));
  repo = path.join(base, 'repo');
  fs.mkdirSync(repo);
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: repo });
  origCwd = process.cwd();
  process.chdir(repo);
});

afterEach(() => {
  process.chdir(origCwd);
  process.env = { ...origEnv };
  fs.rmSync(base, { recursive: true, force: true });
});

function write(rel: string, content: string, mode?: number): void {
  const f = path.join(repo, rel);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, content);
  if (mode) fs.chmodSync(f, mode);
}

async function call(name: string, args: Record<string, unknown> = {}): Promise<{ text: string; isError: boolean; json: Record<string, any> | null }> {
  const res = await new ToolHandler(null).execute(`specship_yolo_${name}`, args);
  const text = res.content.map((c) => c.text).join('\n');
  const start = text.indexOf('{');
  let json: Record<string, any> | null = null;
  try {
    json = start >= 0 ? JSON.parse(text.slice(start)) : null;
  } catch {
    json = null;
  }
  return { text, isError: res.isError === true, json };
}

/** The suite each fake runner reports: CalcTest 3 passing; RefundTest 1 passing, 1 failing. */
const SUITES = `{
  CalcTest: [['adds'], ['subtracts'], ['divides']],
  RefundTest: [['refundsWithinLimit'], ['rejectsOverLimit', 'expected 10 but was 12']],
}`;

/**
 * A fake runner: records argv in runner-args.json, writes one JUnit XML file
 * per selected suite into `<module>/<reportDir>`, exits 1 when a test failed.
 */
function fakeRunner(file: string, kind: 'maven' | 'gradle'): void {
  write(file, `#!/usr/bin/env node
const fs = process.getBuiltinModule('fs'), path = process.getBuiltinModule('path');
const argv = process.argv.slice(2);
fs.writeFileSync(path.join(process.cwd(), 'runner-args.json'), JSON.stringify(argv));
const suites = ${SUITES};
let filter = null, module = '.';
${kind === 'maven'
    ? `for (let i = 0; i < argv.length; i++) {
  if (argv[i].startsWith('-Dtest=')) filter = argv[i].slice(7);
  if (argv[i] === '-pl') module = argv[i + 1];
}
const dir = path.join(process.cwd(), module, 'target', 'surefire-reports');`
    : `for (let i = 0; i < argv.length; i++) {
  if (argv[i] === '--tests') filter = argv[i + 1];
  const m = /^:(.+):test$/.exec(argv[i]); if (m) module = m[1].split(':').join('/');
}
const dir = path.join(process.cwd(), module, 'build', 'test-results', 'test');`}
fs.mkdirSync(dir, { recursive: true });
let failed = 0;
for (const [cls, cases] of Object.entries(suites)) {
  if (filter && !filter.split(',').some((f) => f.split('#')[0] === cls)) continue;
  const xml = cases.map(([n, msg]) => msg
    ? '<testcase classname="com.acme.' + cls + '" name="' + n + '"><failure message="' + msg + '" type="org.opentest4j.AssertionFailedError">trace</failure></testcase>'
    : '<testcase classname="com.acme.' + cls + '" name="' + n + '"/>').join('');
  failed += cases.filter((c) => c[1]).length;
  fs.writeFileSync(path.join(dir, 'TEST-com.acme.' + cls + '.xml'), '<?xml version="1.0"?><testsuite name="com.acme.' + cls + '" tests="' + cases.length + '">' + xml + '</testsuite>');
}
console.log('[INFO] Tests run');
process.exit(failed ? 1 : 0);
`, 0o755);
}

const args = (): string[] => JSON.parse(fs.readFileSync(path.join(repo, 'runner-args.json'), 'utf-8'));
const age = (rel: string): void => {
  const old = new Date(Date.now() - 3_600_000);
  for (const f of fs.readdirSync(path.join(repo, rel))) fs.utimesSync(path.join(repo, rel, f), old, old);
};

// ----------------------------------------------------------------- REQ-BUILD-017

async function reqBuild017A1(): Promise<void> {
  write('pom.xml', '<project/>\n');
  fakeRunner('mvnw', 'maven');
  const r = await call('mvn_test');
  expect(r.isError).toBe(true); // a failing test is an error result that still carries the counts
  expect(r.json).toMatchObject({ tests: 5, failures: 1, errors: 0, skipped: 0, reports: 2 });
  expect(r.json!.exitCode).not.toBe(0);
  expect(r.json!.failed).toHaveLength(1);
  expect(r.json!.failed[0]).toMatchObject({ className: 'com.acme.RefundTest', name: 'rejectsOverLimit', kind: 'failure' });
  expect(r.json!.failed[0].message).toMatch(/^expected 10 but was 12\ntrace/); // the assertion, then its body
  expect(r.text).toMatch(/^1 test\(s\) failed/);
  expect(args()).toEqual(['-B', 'test']);
}

async function reqBuild017A2(): Promise<void> {
  write('pom.xml', '<project/>\n');
  fakeRunner('mvnw', 'maven');
  await call('mvn_test'); // leaves a RefundTest report behind
  age('target/surefire-reports');
  const r = await call('mvn_test', { test: 'CalcTest' });
  expect(r.isError).toBe(false);
  expect(r.json).toMatchObject({ exitCode: 0, tests: 3, failures: 0, reports: 1, failed: [] });
  expect(args()).toEqual(['-B', 'test', '-Dtest=CalcTest', '-Dsurefire.failIfNoSpecifiedTests=false']);
}

async function reqBuild017A3(): Promise<void> {
  write('pom.xml', '<project/>\n');
  fakeRunner('mvnw', 'maven');
  for (const bad of [{ test: 'CalcTest; rm -rf /' }, { test: '-Dmaven.test.skip=true' }, { args: ['deploy'] }, { module: '../other' }, { args: 'x' }]) {
    const r = await call('mvn_test', bad);
    expect(r.isError, JSON.stringify(bad)).toBe(true);
    expect(r.text, JSON.stringify(bad)).toMatch(/Refused|publishes/);
  }
  expect(fs.existsSync(path.join(repo, 'runner-args.json'))).toBe(false); // Maven never started
  expect(isTestFilter('UserServiceTest#creates*,Other+X')).toBe(true);
  expect(isTestFilter('a b')).toBe(false);
  expect(isModulePath('services/payments')).toBe(true);
  expect(isModulePath('/etc')).toBe(false);
}

async function reqBuild017A4(): Promise<void> {
  write('pom.xml', '<project><modules><module>payments</module><module>ledger</module></modules></project>\n');
  write('payments/pom.xml', '<project/>\n');
  write('ledger/pom.xml', '<project/>\n');
  // a stale report from another module's earlier run
  write('ledger/target/surefire-reports/TEST-com.acme.LedgerTest.xml', '<testsuite><testcase classname="com.acme.LedgerTest" name="old"/></testsuite>');
  age('ledger/target/surefire-reports');
  fakeRunner('mvnw', 'maven');
  const r = await call('mvn_test', { module: 'payments' });
  expect(args()).toEqual(['-B', 'test', '-pl', 'payments', '-am']);
  expect(r.json).toMatchObject({ tests: 5, failures: 1, reports: 2 });
  expect(fs.existsSync(path.join(repo, 'payments/target/surefire-reports/TEST-com.acme.CalcTest.xml'))).toBe(true);
}

async function reqBuild017A5(): Promise<void> {
  write('pom.xml', '<project/>\n');
  fakeRunner('mvnw', 'maven');
  // an `mvn` on PATH that must not be used
  write('bin/mvn', '#!/bin/sh\ntouch "$PWD/used-path-mvn"\n', 0o755);
  process.env.PATH = `${path.join(repo, 'bin')}${path.delimiter}${process.env.PATH}`;
  await call('mvn_test', { test: 'CalcTest' });
  expect(fs.existsSync(path.join(repo, 'runner-args.json'))).toBe(true);
  expect(fs.existsSync(path.join(repo, 'used-path-mvn'))).toBe(false);
}

function reqBuild017A6(): void {
  for (const cmd of ['mvn test', './mvnw test -Dtest=CalcTest', 'mvn -pl payments test', 'mvn clean test']) {
    const r = redirectFor(cmd);
    expect(r?.tool, cmd).toBe('specship_yolo_mvn_test');
    expect(denyMessageFor(r!)).toMatch(/specship_yolo_mvn_test \{test\?: "CalcTest" \(what -Dtest= held\)/);
  }
  for (const cmd of ['mvn clean install', 'mvn test-compile', 'mvn package -DskipTests']) expect(redirectFor(cmd)?.tool, cmd).toBe('specship_yolo_mvn_run');
}

/** Real Maven, offline: CalcTest 3 passing, RefundTest 1 passing + 1 failing, a stale report ignored. */
async function realMavenRun(ctx: { skip: () => void }): Promise<void> {
  const mvn = spawnSync('mvn', ['-v'], { encoding: 'utf-8' });
  const m2 = path.join(os.homedir(), '.m2', 'repository');
  const need = ['org/apache/maven/plugins/maven-surefire-plugin/3.5.2', 'org/apache/maven/plugins/maven-compiler-plugin/3.13.0', 'org/apache/maven/plugins/maven-resources-plugin/3.3.1', 'org/junit/jupiter/junit-jupiter/5.11.4'];
  if (mvn.status !== 0 || !need.every((d) => fs.existsSync(path.join(m2, d)))) return ctx.skip();
  write('pom.xml', `<project xmlns="http://maven.apache.org/POM/4.0.0">
  <modelVersion>4.0.0</modelVersion>
  <groupId>com.acme</groupId><artifactId>calc</artifactId><version>1.0</version>
  <properties><maven.compiler.release>17</maven.compiler.release><project.build.sourceEncoding>UTF-8</project.build.sourceEncoding></properties>
  <dependencies><dependency><groupId>org.junit.jupiter</groupId><artifactId>junit-jupiter</artifactId><version>5.11.4</version><scope>test</scope></dependency></dependencies>
  <build><plugins>
    <plugin><artifactId>maven-resources-plugin</artifactId><version>3.3.1</version></plugin>
    <plugin><artifactId>maven-compiler-plugin</artifactId><version>3.13.0</version></plugin>
    <plugin><artifactId>maven-surefire-plugin</artifactId><version>3.5.2</version></plugin>
  </plugins></build>
</project>
`);
  write('src/test/java/com/acme/CalcTest.java', `package com.acme;
import org.junit.jupiter.api.Test;
import static org.junit.jupiter.api.Assertions.assertEquals;
class CalcTest {
  @Test void adds() { assertEquals(4, 2 + 2); }
  @Test void subtracts() { assertEquals(0, 2 - 2); }
  @Test void divides() { assertEquals(1, 2 / 2); }
}
`);
  write('src/test/java/com/acme/RefundTest.java', `package com.acme;
import org.junit.jupiter.api.Test;
import static org.junit.jupiter.api.Assertions.assertEquals;
class RefundTest {
  @Test void refundsWithinLimit() { assertEquals(10, 10); }
  @Test void rejectsOverLimit() { assertEquals(10, 12, "refund over limit"); }
}
`);
  const all = await call('mvn_test', { args: ['-o'] });
  if (/Could not resolve|offline mode/i.test(all.text) && !all.json?.tests) return ctx.skip();
  expect(all.json).toMatchObject({ tests: 5, failures: 1, errors: 0, skipped: 0 });
  expect(all.json!.failed[0]).toMatchObject({ className: 'com.acme.RefundTest', name: 'rejectsOverLimit', kind: 'failure' });
  expect(all.json!.failed[0].message).toMatch(/refund over limit ==> expected: <10> but was: <12>/);
  age('target/surefire-reports');
  const one = await call('mvn_test', { test: 'CalcTest', args: ['-o'] });
  expect(one.isError).toBe(false);
  expect(one.json).toMatchObject({ exitCode: 0, tests: 3, failures: 0, reports: 1 });
}

// ----------------------------------------------------------------- REQ-BUILD-018

async function reqBuild018A1(): Promise<void> {
  write('build.gradle', "plugins { id 'java' }\n");
  fakeRunner('gradlew', 'gradle');
  const r = await call('gradle_test');
  expect(r.json).toMatchObject({ tests: 5, failures: 1, reports: 2 });
  expect(r.json!.failed[0]).toMatchObject({ className: 'com.acme.RefundTest', name: 'rejectsOverLimit' });
  expect(r.json!.failed[0].message).toMatch(/^expected 10 but was 12/);
  expect(args()).toEqual(['test', '--console=plain', '--no-daemon']);
}

async function reqBuild018A2(): Promise<void> {
  write('settings.gradle', "include 'app'\n");
  write('app/build.gradle', "plugins { id 'java' }\n");
  fakeRunner('gradlew', 'gradle');
  const r = await call('gradle_test', { test: 'CalcTest', module: 'app' });
  expect(args()).toEqual([':app:test', '--tests', 'CalcTest', '--console=plain', '--no-daemon']);
  expect(r.isError).toBe(false);
  expect(r.json).toMatchObject({ exitCode: 0, tests: 3, failures: 0 });
  expect(fs.existsSync(path.join(repo, 'app/build/test-results/test/TEST-com.acme.CalcTest.xml'))).toBe(true);
}

async function reqBuild018A3(): Promise<void> {
  write('build.gradle', "plugins { id 'java' }\n");
  fakeRunner('gradlew', 'gradle');
  for (const bad of [{ args: ['--continuous'] }, { args: ['-t'] }, { test: 'X --init-script evil.gradle' }]) {
    const r = await call('gradle_test', bad);
    expect(r.isError, JSON.stringify(bad)).toBe(true);
  }
  expect(fs.existsSync(path.join(repo, 'runner-args.json'))).toBe(false);
  const none = await call('gradle_test', { projectPath: '.' });
  expect(none.isError).toBe(true); // the fake reports a failing test
  fs.rmSync(path.join(repo, 'build.gradle'));
  expect((await call('gradle_test')).text).toMatch(/no Gradle build/);
}

function reqBuild018A4(): void {
  for (const cmd of ['./gradlew test', 'gradle :app:test --tests com.acme.CalcTest', '.\\gradlew.bat test']) {
    expect(redirectFor(cmd)?.tool, cmd).toBe('specship_yolo_gradle_test');
  }
  expect(denyMessageFor(redirectFor('./gradlew test')!)).toMatch(/specship_yolo_gradle_test/);
  expect(redirectFor('./gradlew build')?.tool).toBe('specship_yolo_gradle_run');
}

function summaryIgnoresUnreadableReports(): void {
  fs.mkdirSync(path.join(repo, 'target/surefire-reports'), { recursive: true });
  fs.writeFileSync(path.join(repo, 'target/surefire-reports/TEST-broken.xml'), '<testsuite><testcase name="half');
  fs.writeFileSync(path.join(repo, 'target/surefire-reports/TEST-ok.xml'), '<testsuite><testcase classname="A" name="b"><error message="NPE" type="java.lang.NullPointerException"/></testcase><testcase classname="A" name="c"><skipped/></testcase></testsuite>');
  const s = summarizeTestReports(repo, 'maven', Date.now() - 1000, { exitCode: 1, timedOut: false, output: Array.from({ length: 250 }, (_, i) => `line ${i}`).join('\n') });
  expect(s).toMatchObject({ tests: 2, failures: 0, errors: 1, skipped: 1 });
  expect(s.failed).toEqual([{ className: 'A', name: 'b', kind: 'error', message: 'NPE' }]);
  expect(s.output.split('\n')).toHaveLength(201);
  expect(s.output).toMatch(/^\[… 50 earlier lines cut\]/);
}

describe.skipIf(!POSIX)('specship_yolo_mvn_test (REQ-BUILD-017)', () => {
  it('runs all tests and returns the counts and each failure (REQ-BUILD-017.A1)', reqBuild017A1, T);
  it('runs one test and ignores reports from earlier runs (REQ-BUILD-017.A2)', reqBuild017A2, T);
  it('refuses a filter, goal or module that is not a test selection (REQ-BUILD-017.A3)', reqBuild017A3, T);
  it('runs one module with -pl -am and counts only its run (REQ-BUILD-017.A4)', reqBuild017A4, T);
  it('uses the project Maven wrapper over mvn on PATH (REQ-BUILD-017.A5)', reqBuild017A5, T);
  it('redirects mvn test in the shell to the tool (REQ-BUILD-017.A6)', reqBuild017A6);
  it('reads real Surefire reports from an offline Maven run (REQ-BUILD-017.A1, A2)', realMavenRun, 180_000);
  it('counts errors and skips apart, skips unreadable reports and keeps the last 200 lines', summaryIgnoresUnreadableReports);
});

describe.skipIf(!POSIX)('specship_yolo_gradle_test (REQ-BUILD-018)', () => {
  it('runs all tests and returns the counts and each failure (REQ-BUILD-018.A1)', reqBuild018A1, T);
  it('runs one filter in one project (REQ-BUILD-018.A2)', reqBuild018A2, T);
  it('refuses continuous builds and unsafe filters (REQ-BUILD-018.A3)', reqBuild018A3, T);
  it('redirects gradle test in the shell to the tool (REQ-BUILD-018.A4)', reqBuild018A4);
});
