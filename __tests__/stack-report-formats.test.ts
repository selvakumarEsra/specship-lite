/**
 * STACK-RUN-DOC — the ingest reads JUnit XML (REQ-STACK-002) and `go test -json`
 * (REQ-STACK-003), choosing the format from the content (REQ-STACK-004).
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import SpecShip from '../src';
import { parseJunitXmlReport } from '../src/verify/junit-xml';
import { parseGoTestJsonReport } from '../src/verify/go-test-json';
import { ProjectFiles } from '../src/verify/report-files';
import { parseTestReport, readTestReport, TestReportParseError } from '../src/verify/report-ingest';
import type { SpecLink } from '../src/types';

let dir: string;
const write = (rel: string, body: string): void => {
  fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
  fs.writeFileSync(path.join(dir, rel), body, 'utf-8');
};
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stack-fmt-'));
});
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

const SUREFIRE = (status: 'pass' | 'fail' | 'skip' | 'error') => `<?xml version="1.0" encoding="UTF-8"?>
<testsuite xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" name="com.acme.BillingTest" tests="1">
  <properties><property name="java.version" value="21"/></properties>
  <testcase name="chargesFee" classname="com.acme.BillingTest" time="0.01">${
    status === 'fail'
      ? '<failure message="expected: &lt;5&gt; but was: &lt;4&gt;" type="org.opentest4j.AssertionFailedError"><![CDATA[at com.acme.BillingTest.chargesFee(BillingTest.java:12) <raw>]]></failure>'
      : status === 'error'
        ? '<error message="boom" type="java.lang.IllegalStateException"/>'
        : status === 'skip'
          ? '<skipped message="disabled"/>'
          : ''
  }</testcase>
  <testcase name="nestedCase" classname="com.acme.BillingTest$Refunds" time="0.0"/>
  <system-out><![CDATA[log line]]></system-out>
</testsuite>
`;

function reqStack002A1(): void {
  write('src/test/java/com/acme/BillingTest.java', 'class BillingTest {}');
  const files = new ProjectFiles(dir);
  const status = (s: 'pass' | 'fail' | 'skip' | 'error') => parseJunitXmlReport(SUREFIRE(s), files)[0]!.status;
  expect(status('pass')).toBe('passed');
  expect(status('fail')).toBe('failed');
  expect(status('error')).toBe('failed');
  expect(status('skip')).toBe('skipped');
}

function reqStack002A2(): void {
  write('src/test/java/com/acme/BillingTest.java', 'class BillingTest {}');
  write('src/main/java/com/acme/Billing.java', 'class Billing {}');
  write('tests/test_billing.py', 'def test_charges_fee():\n    pass\n');
  const files = new ProjectFiles(dir);
  const [java, nested] = parseJunitXmlReport(SUREFIRE('pass'), files);
  expect(java!.file).toBe('src/test/java/com/acme/BillingTest.java');
  expect(java!.fullName).toBe('com.acme.BillingTest.chargesFee');
  expect(nested!.file).toBe('src/test/java/com/acme/BillingTest.java'); // `$Refunds` → its outer class
  const pytest = `<?xml version="1.0"?><testsuites><testsuite name="pytest">
    <testcase classname="tests.test_billing" name="test_charges_fee" time="0.001"/>
    <testcase classname="tests.test_billing.TestRefunds" name="test_refund" time="0.001"/>
    <testcase classname="x" file="tests/test_billing.py" name="test_by_file_attr"/>
  </testsuite></testsuites>`;
  expect(parseJunitXmlReport(pytest, files).map((c) => c.file)).toEqual([
    'tests/test_billing.py',
    'tests/test_billing.py',
    'tests/test_billing.py',
  ]);
}

function reqStack002A3(): void {
  write('target/surefire-reports/TEST-com.acme.BillingTest.xml', SUREFIRE('pass'));
  write('target/surefire-reports/TEST-com.acme.OtherTest.xml', SUREFIRE('fail').replace(/BillingTest/g, 'OtherTest'));
  write('target/surefire-reports/com.acme.BillingTest.txt', 'plain text summary — ignored');
  const { cases, source } = readTestReport(dir, 'target/surefire-reports');
  expect(source).toBe('junit-xml');
  expect(cases.map((c) => c.status)).toEqual(['passed', 'passed', 'failed', 'passed']);

  write('bad/TEST-a.xml', SUREFIRE('pass'));
  write('bad/TEST-b.xml', '<html><body>not junit</body></html>');
  expect(() => readTestReport(dir, 'bad')).toThrow(/bad\/TEST-b\.xml: not a JUnit XML report/);
  write('empty/readme.md', 'no reports');
  expect(() => readTestReport(dir, 'empty')).toThrow(TestReportParseError);
}

function reqStack002A4(): void {
  const [c] = parseJunitXmlReport(SUREFIRE('fail'), new ProjectFiles(dir));
  expect(c!.failureMessage).toContain('expected: <5> but was: <4>');
  expect(c!.failureMessage).toContain('BillingTest.java:12) <raw>'); // CDATA kept verbatim
  const named = parseJunitXmlReport(
    '<testsuite><testcase classname="a.B" name="handles &quot;quotes&quot; &amp; &#x3C;tags&#62;"/></testsuite>',
    new ProjectFiles(dir)
  );
  expect(named[0]!.title).toBe('handles "quotes" & <tags>');
}

const GO_STREAM = (charge: 'pass' | 'fail') =>
  [
    { Action: 'start', Package: 'example.com/shop/billing' },
    { Action: 'run', Package: 'example.com/shop/billing', Test: 'TestCharge' },
    { Action: 'output', Package: 'example.com/shop/billing', Test: 'TestCharge', Output: '=== RUN   TestCharge\n' },
    { Action: 'run', Package: 'example.com/shop/billing', Test: 'TestCharge/zero' },
    ...(charge === 'fail'
      ? [{ Action: 'output', Package: 'example.com/shop/billing', Test: 'TestCharge/zero', Output: '    charge_test.go:9: got 4 want 5\n' }]
      : []),
    { Action: charge, Package: 'example.com/shop/billing', Test: 'TestCharge/zero' },
    { Action: charge, Package: 'example.com/shop/billing', Test: 'TestCharge' },
    { Action: 'skip', Package: 'example.com/shop/billing', Test: 'TestSlow' },
    { Action: charge, Package: 'example.com/shop/billing' },
  ]
    .map((e) => JSON.stringify(e))
    .join('\n') + '\n';

function reqStack003A1(): void {
  write('go.mod', 'module example.com/shop\n\ngo 1.22\n');
  write('billing/charge.go', 'package billing\n');
  write('billing/charge_test.go', 'package billing\n\nimport "testing"\n\nfunc TestCharge(t *testing.T) {}\n');
  write('billing/slow_test.go', 'package billing\n\nimport "testing"\n\nfunc TestSlow(t *testing.T) {}\n');
  const cases = parseGoTestJsonReport(GO_STREAM('pass'), new ProjectFiles(dir));
  expect(cases.map((c) => [c.title, c.file, c.status])).toEqual([
    ['TestCharge/zero', 'billing/charge_test.go', 'passed'],
    ['TestCharge', 'billing/charge_test.go', 'passed'],
    ['TestSlow', 'billing/slow_test.go', 'skipped'],
  ]);
  const failed = parseGoTestJsonReport(GO_STREAM('fail'), new ProjectFiles(dir));
  expect(failed[0]!.status).toBe('failed');
  expect(failed[0]!.failureMessage).toContain('got 4 want 5');
}

function reqStack003A2(): void {
  const files = new ProjectFiles(dir);
  expect(() => parseGoTestJsonReport('{"Action":"run","Package":"p","Test":"T"}\nnot json\n', files)).toThrow(/line 2/);
  expect(() => parseGoTestJsonReport('{"Action":"start","Package":"p"}\n{"Action":"pass","Package":"p"}\n', files)).toThrow(
    /no test results/
  );
  expect(() => parseGoTestJsonReport('', files)).toThrow(TestReportParseError);
}

function reqStack004A1(): void {
  write('src/test/java/com/acme/BillingTest.java', 'class BillingTest {}');
  write('go.mod', 'module example.com/shop\n');
  write('billing/charge_test.go', 'package billing\nfunc TestCharge(t *testing.T) {}\n');
  const vitest = JSON.stringify({
    testResults: [{ name: path.join(dir, '__tests__/a.test.ts'), assertionResults: [{ title: 't', status: 'passed' }] }],
  });
  expect(parseTestReport(vitest, dir).source).toBe('vitest-json');
  expect(parseTestReport(vitest, dir).cases[0]!.file).toBe('__tests__/a.test.ts');
  // A runner reporting REAL paths for a project opened through a symlink
  // still resolves inside the project.
  const link = `${dir}-link`;
  fs.symlinkSync(dir, link, 'dir');
  try {
    const real = JSON.stringify({
      testResults: [{ name: path.join(fs.realpathSync(dir), '__tests__/a.test.ts'), assertionResults: [{ title: 't', status: 'passed' }] }],
    });
    expect(parseTestReport(real, link).cases[0]!.file).toBe('__tests__/a.test.ts');
  } finally {
    fs.unlinkSync(link);
  }
  expect(parseTestReport(SUREFIRE('pass'), dir).source).toBe('junit-xml');
  expect(parseTestReport(`﻿${SUREFIRE('pass')}`, dir).source).toBe('junit-xml');
  expect(parseTestReport(GO_STREAM('pass'), dir).source).toBe('go-test-json');
  // A JSON object that is neither still fails as before (vitest contract).
  expect(() => parseTestReport('{"foo":1}', dir)).toThrow(/testResults/);
}

const SPEC = `---
id: FMT-DOC
title: Format fixture
---

<!-- id: FMT-DOC -->
# Format fixture

<!-- id: REQ-FMT-001 -->
## Billing MUST charge a fee

verifies:
  - src/test/java/com/acme/BillingTest.java:BillingTest.chargesFee

<!-- id: REQ-FMT-002 -->
## Go billing MUST charge a fee

verifies:
  - billing/charge_test.go:TestCharge
`;

async function reqStack004A2(): Promise<void> {
  write('src/test/java/com/acme/BillingTest.java', 'package com.acme;\n\nclass BillingTest {\n  void chargesFee() {}\n}\n');
  write('go.mod', 'module example.com/shop\n\ngo 1.22\n');
  write('billing/charge_test.go', 'package billing\n\nimport "testing"\n\nfunc TestCharge(t *testing.T) {}\n');
  write('specs/fmt.md', SPEC);
  const cg = await SpecShip.init(dir);
  try {
    await cg.indexAll();
    const link = (id: string): SpecLink => cg.getSpecQueries().getLinksBySpec(id).find((l) => l.kind === 'tests')!;
    const source = (id: string): unknown =>
      ((link(id).metadata?.verification as Record<string, unknown>)?.run as Record<string, unknown>)?.source;
    write('target/surefire-reports/TEST-com.acme.BillingTest.xml', SUREFIRE('pass'));
    const r1 = cg.verifyFromReport('target/surefire-reports');
    expect(r1.promoted.map((p) => p.specId)).toEqual(['REQ-FMT-001']);
    expect(link('REQ-FMT-001').state).toBe('verified');
    expect(source('REQ-FMT-001')).toBe('junit-xml');

    write('go-report.jsonl', GO_STREAM('pass'));
    cg.verifyFromReport('go-report.jsonl');
    expect(link('REQ-FMT-002').state).toBe('verified');
    expect(source('REQ-FMT-002')).toBe('go-test-json');
  } finally {
    cg.close();
  }
}

describe('STACK-RUN-DOC — report formats', () => {
  it('REQ-STACK-002.A1: failure/error → failed, skipped → skipped, else passed', reqStack002A1);
  it('REQ-STACK-002.A2: Surefire and pytest cases resolve to their test files', reqStack002A2);
  it('REQ-STACK-002.A3: a directory of reports is read whole, and a foreign file fails naming it', reqStack002A3);
  it('REQ-STACK-002.A4: entities and CDATA are decoded into names and failure messages', reqStack002A4);
  it('REQ-STACK-003.A1: go tests resolve to the _test.go file declaring them; subtests to their parent', reqStack003A1);
  it('REQ-STACK-003.A2: a non-event line or a stream with no test results is a parse error', reqStack003A2);
  it('REQ-STACK-004.A1: the format is chosen from the content', reqStack004A1);
  it('REQ-STACK-004.A2: the verification record names the source format', reqStack004A2, 30_000);
});
