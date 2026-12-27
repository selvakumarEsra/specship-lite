/**
 * PEVID-DOC REQ-PEVID-001 — each property library's output is read into one
 * run record. fast-check runs for real (vitest in a temp project); jqwik,
 * Hypothesis and rapid are read from reports in each tool's real format.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { describe, expect, it } from 'vitest';
import { fastCheckSetupSource, declaredBounds } from '../src/properties/evidence/fast-check-setup';
import { defaultEvidenceExec } from '../src/properties/evidence/lane';
import { runNodePropertyLane } from '../src/properties/evidence/node-lane';
import {
  hypothesisRunsFromJunit,
  jqwikRunsFromJunit,
  rapidRunsFromGoJson,
  readFastCheckLog,
  testMatchesProperty,
} from '../src/properties/evidence/runs';

const ROOT = path.join(__dirname, '..');
const haveVitest = ['vitest', 'fast-check'].every((p) => fs.existsSync(path.join(ROOT, 'node_modules', p)));

const JQWIK_XML = `<?xml version="1.0" encoding="UTF-8"?>
<testsuite xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" name="com.acme.FeeProperties" time="0.412" tests="2" errors="0" skipped="0" failures="1">
  <properties><property name="java.version" value="21.0.2"/></properties>
  <testcase name="reqPay014P1" classname="com.acme.FeeProperties" time="0.201">
    <system-out><![CDATA[timestamp = 2026-12-28T10:00:00.000, FeeProperties:reqPay014P1 =
                              |-----------------------jqwik-----------------------
tries = 1000                  | # of calls to property
checks = 980                  | # of not rejected calls
generation = RANDOMIZED       | parameters are randomly generated
after-failure = SAMPLE_FIRST  | try previously failed sample, then previous seed
when-fixed-seed = ALLOW       | fixing the random seed is allowed
edge-cases#mode = MIXIN       | edge cases are mixed in
edge-cases#total = 4          | # of all combined edge cases
edge-cases#tried = 4          | # of edge cases tried in current run
seed = -2318947618392847102   | random seed to reproduce generated values
]]></system-out>
  </testcase>
  <testcase name="reqPay014P2" classname="com.acme.FeeProperties" time="0.12">
    <failure message="Property [FeeProperties:reqPay014P2] failed with sample {0=101}" type="org.opentest4j.AssertionFailedError"><![CDATA[org.opentest4j.AssertionFailedError: Property [FeeProperties:reqPay014P2] failed with sample {0=101}
	at com.acme.FeeProperties.reqPay014P2(FeeProperties.java:22)]]></failure>
    <system-out><![CDATA[timestamp = 2026-12-28T10:00:00.300, FeeProperties:reqPay014P2 =
  org.opentest4j.AssertionFailedError:
    Property [FeeProperties:reqPay014P2] failed with sample {0=101}

                              |-----------------------jqwik-----------------------
tries = 13                    | # of calls to property
checks = 13                   | # of not rejected calls
generation = RANDOMIZED       | parameters are randomly generated
seed = 4213                   | random seed to reproduce generated values

Shrunk Sample (7 steps)
-----------------------
  amount: 101

Original Sample
---------------
  amount: 873
]]></system-out>
  </testcase>
</testsuite>
`;

const HYPOTHESIS_XML = `<?xml version="1.0" encoding="utf-8"?><testsuites><testsuite name="pytest" errors="0" failures="1" skipped="0" tests="2" time="0.9" timestamp="2026-12-28T10:00:00" hostname="ci">
<testcase classname="tests.test_fee" name="test_req_pay_014_p1" time="0.3" />
<testcase classname="tests.test_fee" name="test_req_pay_014_p2" time="0.5"><failure message="AssertionError: assert 101 &lt;= 100">@given(st.integers(min_value=0, max_value=1000))
&gt;   def test_req_pay_014_p2(amount):

tests/test_fee.py:12:
E   AssertionError: assert 101 &lt;= 100
E   Falsifying example: test_req_pay_014_p2(
E       amount=100,
E   )
E   You can reproduce this example by temporarily adding @reproduce_failure('6.122.3', b'AAFk') as a decorator on your test case</failure></testcase>
</testsuite></testsuites>
`;

const HYPOTHESIS_STATS = `============================ Hypothesis Statistics =============================

tests/test_fee.py::test_req_pay_014_p1:

  - during reuse phase (0.00 seconds):
    - Typical runtimes: ~ 0-1 ms, of which < 1ms in data generation
    - 2 passing examples, 0 failing examples, 0 invalid examples

  - during generate phase (0.21 seconds):
    - Typical runtimes: ~ 0-1 ms, of which < 1ms in data generation
    - 98 passing examples, 0 failing examples, 31 invalid examples
    - Events:
      * 24.03%, failed to satisfy assume() in test_req_pay_014_p1 (line 8)

  - Stopped because settings.max_examples=100
`;

const RAPID_JSON = [
  { Action: 'run', Package: 'example.com/shop/billing', Test: 'TestReqPay014P1' },
  { Action: 'output', Package: 'example.com/shop/billing', Test: 'TestReqPay014P1', Output: '=== RUN   TestReqPay014P1\n' },
  { Action: 'output', Package: 'example.com/shop/billing', Test: 'TestReqPay014P1', Output: '    fee_test.go:11: [rapid] OK, passed 100 tests (1.21ms)\n' },
  { Action: 'pass', Package: 'example.com/shop/billing', Test: 'TestReqPay014P1', Elapsed: 0 },
  { Action: 'run', Package: 'example.com/shop/billing', Test: 'TestReqPay014P2' },
  { Action: 'output', Package: 'example.com/shop/billing', Test: 'TestReqPay014P2', Output: '    fee_test.go:20: [rapid] failed after 7 tests: cap exceeded: 101 > 100\n' },
  { Action: 'output', Package: 'example.com/shop/billing', Test: 'TestReqPay014P2', Output: '        To reproduce, specify -run="TestReqPay014P2" -rapid.seed=8812736455\n' },
  { Action: 'output', Package: 'example.com/shop/billing', Test: 'TestReqPay014P2', Output: '        Failed test output:\n' },
  { Action: 'output', Package: 'example.com/shop/billing', Test: 'TestReqPay014P2', Output: '    fee_test.go:16: [rapid] draw amount: 100\n' },
  { Action: 'fail', Package: 'example.com/shop/billing', Test: 'TestReqPay014P2', Elapsed: 0.01 },
  { Action: 'fail', Package: 'example.com/shop/billing', Elapsed: 0.02 },
]
  .map((e) => JSON.stringify(e))
  .join('\n');

describe('REQ-PEVID-001 — each property library is read into one run record', () => {
  it.skipIf(!haveVitest)('REQ-PEVID-001.A1: the generated fast-check setup records tries, discards, seed, path and the shrunk counterexample, and still fails a failed run', function reqPevid001A1() {
    const src = fastCheckSetupSource({ logPath: '/tmp/x.jsonl', tries: 100, seed: 42, properties: [] });
    expect(src).toContain('fc.configureGlobal');
    expect(src).toContain('"tries":100');

    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pevid-fc-')));
    try {
      fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'x', private: true, type: 'module', devDependencies: { vitest: '*' } }));
      fs.mkdirSync(path.join(dir, 'src'));
      fs.mkdirSync(path.join(dir, '__tests__'));
      fs.writeFileSync(path.join(dir, 'src', 'cap.ts'), 'export function cap(a: number): number { return a > 50 ? a + 1 : a; }\n');
      fs.writeFileSync(
        path.join(dir, '__tests__', 'cap.test.ts'),
        "import { it } from 'vitest';\nimport fc from 'fast-check';\nimport { cap } from '../src/cap';\n" +
          "it('REQ-CAP-001.P1: cap stays under 100', () => { fc.assert(fc.property(fc.integer({ min: 0, max: 1000 }), (a) => cap(a) <= 100)); });\n" +
          "it('REQ-CAP-001.P2: even amounts pass', () => { fc.assert(fc.property(fc.integer({ min: 0, max: 9 }), (a) => { fc.pre(a % 2 === 0); return cap(a) === a; })); });\n",
      );
      fs.symlinkSync(path.join(ROOT, 'node_modules'), path.join(dir, 'node_modules'), 'dir');
      const props = ['REQ-CAP-001.P1', 'REQ-CAP-001.P2'].map((id) => ({
        id, requirementId: 'REQ-CAP-001', framework: 'fast-check' as const, targetFile: 'src/cap.ts',
        testFile: '__tests__/cap.test.ts', testFilter: id, bounds: id.endsWith('P2') ? [0, 9] : [],
      }));
      const work = path.join(dir, '.specship', 'pe');
      const [bad, ok] = runNodePropertyLane(props, { projectRoot: dir, workDir: work, tries: 100, seed: 42, deadline: null, exec: defaultEvidenceExec });
      expect(bad!.record).toMatchObject({ failed: true, seed: '42', counterexample: '[100]' });
      expect(bad!.record!.path).toMatch(/^\d+(:\d+)*$/);
      expect(bad!.record!.shrinks!).toBeGreaterThan(0);
      expect(bad!.testFailure).toMatch(/Property failed after \d+ tests/);
      expect(ok!.record).toMatchObject({ failed: false, tries: 100, seed: '42' });
      expect(ok!.record!.discards!).toBeGreaterThan(0);
      expect(ok!.record!.boundaries).toEqual({ declared: [0, 9], produced: [0] });
      expect(ok!.coverage?.has('src/cap.ts')).toBe(true);

      const parsed = readFastCheckLog('{"test":"t","tries":5,"discards":1,"seed":7,"failed":false}\nnot json\n');
      expect(parsed).toEqual([{ test: 't', framework: 'fast-check', tries: 5, discards: 1, seed: '7', path: null, failed: false, counterexample: null, shrinks: null }]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);

  it('REQ-PEVID-001.A2: jqwik yields tries, discards and seed from its report block, and the shrunk sample on failure', function reqPevid001A2() {
    const [p1, p2] = jqwikRunsFromJunit(JQWIK_XML);
    expect(p1).toMatchObject({ test: 'reqPay014P1', framework: 'jqwik', tries: 1000, discards: 20, seed: '-2318947618392847102', failed: false });
    expect(p2).toMatchObject({ test: 'reqPay014P2', tries: 13, discards: 0, seed: '4213', failed: true, counterexample: 'amount=101', shrinks: 7 });
  });

  it('REQ-PEVID-001.A3: Hypothesis yields the falsifying call and seed, and tries and discards from its statistics', function reqPevid001A3() {
    const [p1, p2] = hypothesisRunsFromJunit(HYPOTHESIS_XML, { statistics: HYPOTHESIS_STATS, seed: '1234' });
    expect(p1).toMatchObject({ test: 'test_req_pay_014_p1', framework: 'Hypothesis', tries: 100, discards: 31, failed: false });
    expect(p2).toMatchObject({ test: 'test_req_pay_014_p2', failed: true, counterexample: 'test_req_pay_014_p2(amount=100)', seed: '1234' });
    expect(p2!.path).toContain('AAFk');
    const seeded = hypothesisRunsFromJunit(HYPOTHESIS_XML.replace('You can reproduce', 'You can add @seed(99) to this test. You can reproduce'));
    expect(seeded.find((r) => r.failed)!.seed).toBe('99');
  });

  it('REQ-PEVID-001.A4: rapid yields tries, and on failure the tries, seed and drawn values', function reqPevid001A4() {
    const [p1, p2] = rapidRunsFromGoJson(RAPID_JSON);
    expect(p1).toMatchObject({ test: 'TestReqPay014P1', framework: 'rapid', tries: 100, discards: null, failed: false });
    expect(p2).toMatchObject({ test: 'TestReqPay014P2', tries: 7, seed: '8812736455', failed: true, counterexample: 'amount=100' });
  });

  it('REQ-PEVID-001.A5: a test is tied by property id or planned test name, never by a longer id', function reqPevid001A5() {
    expect(testMatchesProperty('REQ-PAY-014.P1: totals balance', 'REQ-PAY-014.P1', 'fast-check')).toBe(true);
    expect(testMatchesProperty('req-pay-014.p1 lower case', 'REQ-PAY-014.P1', 'fast-check')).toBe(true);
    expect(testMatchesProperty('reqPay014P1', 'REQ-PAY-014.P1', 'jqwik')).toBe(true);
    expect(testMatchesProperty('test_req_pay_014_p1', 'REQ-PAY-014.P1', 'Hypothesis')).toBe(true);
    expect(testMatchesProperty('TestReqPay014P1/sub', 'REQ-PAY-014.P1', 'rapid')).toBe(true);
    expect(testMatchesProperty('REQ-PAY-014.P10: other', 'REQ-PAY-014.P1', 'fast-check')).toBe(false);
    expect(testMatchesProperty('reqPay014P10', 'REQ-PAY-014.P1', 'jqwik')).toBe(false);
    expect(declaredBounds('amount 0.01..1e9 at 2 dp; strings of length 0..400; 0..20 keys; depth 0..4')).toEqual([0.01, 1e9]);
  });
});
