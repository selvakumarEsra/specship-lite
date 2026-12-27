/**
 * Readiness gate and evidence plan for properties (PROP-DOC, REQ-PROP-009).
 */
import { describe, it, expect, afterEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as YAML from 'yaml';
import { assessReadinessFromFile, formatEvidencePlan } from '../src/spec-quality/readiness';
import { PROPERTY_KINDS } from '../src/properties/catalog';
import { doc, goodProp, prop, req } from './helpers/property-fixtures';

const tmpDirs: string[] = [];
afterEach(() => {
  for (const d of tmpDirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

function project(spec: string, files: Record<string, string> = {}): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'prop-ready-'));
  tmpDirs.push(dir);
  for (const [rel, body] of Object.entries({ 'specs/pay.md': spec, ...files })) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), body);
  }
  return dir;
}

/** A ledger that dispositions every row for REQ-PAY-001 with one criterion and the given targets. */
function ledger(targets: string[], signalKeys: string[] = []): string {
  return YAML.stringify({
    requirement: 'REQ-PAY-001',
    criteria: { A1: 'PROPERTY P1' },
    targets: Object.fromEntries(targets.map((t) => [t, Object.fromEntries(PROPERTY_KINDS.map((k) => [k, 'DOES NOT APPLY — fixture']))])),
    signals: Object.fromEntries(signalKeys.map((k) => [k, 'EXAMPLE'])),
  });
}

const CRITERION = ['A transfer with an invalid amount is rejected with an error.'];

function readyProject(properties: string[], targets: string[], extraFiles: Record<string, string> = {}): string {
  return project(doc(req({ criteria: CRITERION, properties })), {
    'specs/ledgers/REQ-PAY-001.yaml': ledger(targets),
    ...extraFiles,
  });
}

function reqProp009A1(): void {
  const twoReqs = doc(req({ criteria: CRITERION }) + '\n' + req({ id: 'REQ-PAY-002', title: 'Fees MUST post', prose: 'properties: none — glue' }));
  const dir = project(twoReqs);
  const blocked = assessReadinessFromFile(dir, 'REQ-PAY-001');
  expect(blocked.ready).toBe(false);
  expect(blocked.reasons.join('\n')).toMatch(/prop_missing/);
  // REQ-PAY-001's property error does not block its sibling.
  const sibling = assessReadinessFromFile(dir, 'REQ-PAY-002');
  expect(sibling.ready).toBe(true);
  // Any other property error blocks too.
  const bad = project(doc(req({ criteria: CRITERION, properties: [goodProp(undefined, { oracle: 'transfer(x) == transfer(x)' })] })), {
    'src/pay.ts': 'export function transfer() {}\n',
    'specs/ledgers/REQ-PAY-001.yaml': ledger(['src/pay.ts:transfer']),
  });
  const r = assessReadinessFromFile(bad, 'REQ-PAY-001');
  expect(r.ready).toBe(false);
  expect(r.reasons.join('\n')).toMatch(/prop_oracle_tautology/);
}

function reqProp009A2(): void {
  const targets = ['src/Pay.java:Pay.execute', 'src/pay.ts:transfer', 'src/pay.py:transfer', 'pay/pay.go:Transfer'];
  const properties = targets.map((t, i) => goodProp(`REQ-PAY-001.P${i + 1}`, { target: t, oracle: `sum(debits) == sum(credits) + fee + ${i}` }));
  const files = Object.fromEntries(targets.map((t) => [t.split(':')[0]!, '// fixture\n']));
  const dir = readyProject(properties, targets, files);
  const r = assessReadinessFromFile(dir, 'REQ-PAY-001');
  expect(r.reasons).toEqual([]);
  expect(r.ready).toBe(true);
  expect(r.properties.map((p) => [p.propertyId, p.kind, p.framework, p.testName])).toEqual([
    ['REQ-PAY-001.P1', 'conservation', 'jqwik', 'reqPay001P1'],
    ['REQ-PAY-001.P2', 'conservation', 'fast-check', 'reqPay001P2'],
    ['REQ-PAY-001.P3', 'conservation', 'Hypothesis', 'test_req_pay_001_p3'],
    ['REQ-PAY-001.P4', 'conservation', 'rapid', 'TestReqPay001P4'],
  ]);
  expect(r.properties[0]!.target).toBe('src/Pay.java:Pay.execute');
  const text = formatEvidencePlan(r);
  expect(text).toContain('Property plan');
  expect(text).toContain('REQ-PAY-001.P3 → conservation → Hypothesis → test_req_pay_001_p3');
}

function reqProp009A3(): void {
  const properties = [
    goodProp('REQ-PAY-001.P1', { oracle: 'sum(a) == sum(b)' }),
    goodProp('REQ-PAY-001.P2', { tags: 'business', oracle: 'sum(c) == sum(d)' }),
    prop('REQ-PAY-001.P3', 'For every page size the pages concatenate to the full list.', {
      kind: 'metamorphic', target: 'src/pay.ts:transfer', inputs: 'page size 1..50; currency in {EUR, USD}', oracle: 'concat(pages) == all', covers: 'A1',
    }),
  ];
  const dir = readyProject(properties, ['src/pay.ts:transfer'], { 'src/pay.ts': 'export function transfer() {}\n' });
  const r = assessReadinessFromFile(dir, 'REQ-PAY-001');
  expect(r.ready).toBe(true);
  expect(r.properties.map((p) => p.propertyId)).toEqual(['REQ-PAY-001.P2', 'REQ-PAY-001.P1', 'REQ-PAY-001.P3']);
  expect(r.properties[0]!.business).toBe(true);
  expect(r.properties[1]!.generator).toContain('fc.double({ min: 0.01, max: 1e9, noNaN: true })');
  expect(r.properties[2]!.generator).toContain('fc.integer({ min: 1, max: 50 })');
  expect(r.properties[2]!.generator).toContain('fc.constantFrom("EUR", "USD")');
  expect(formatEvidencePlan(r)).toMatch(/REQ-PAY-001\.P2 \[business\]/);
}

function reqProp009A4(): void {
  const dir = project(doc(req({ criteria: CRITERION, prose: 'properties: none — copy change only' })));
  const r = assessReadinessFromFile(dir, 'REQ-PAY-001');
  expect(r.ready).toBe(true);
  expect(r.propertyWaiver).toBe('copy change only');
  expect(formatEvidencePlan(r)).toContain('Properties: none — waived: copy change only');
  const fileLevel = project(doc(req({ criteria: CRITERION }), 'properties: none — predates the contract'));
  expect(formatEvidencePlan(assessReadinessFromFile(fileLevel, 'REQ-PAY-001'))).toContain('waived: predates the contract');
}

describe('readiness and the property plan (REQ-PROP-009)', () => {
  it('REQ-PROP-009.A1: a property lint error makes the requirement not ready, without blocking siblings', reqProp009A1);
  it('REQ-PROP-009.A2: each property is planned with its framework and a language-style test name', reqProp009A2);
  it('REQ-PROP-009.A3: business properties come first and ranges become bounded generators', reqProp009A3);
  it('REQ-PROP-009.A4: a waived requirement shows its waiver and reason in the plan', reqProp009A4);
});
