/**
 * The property ledger (PROP-DOC, REQ-PROP-007).
 */
import { describe, it, expect, afterEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as YAML from 'yaml';
import { lintSpecSource, type LintFinding } from '../src/spec-lint/lint';
import type { PropertyLintContext } from '../src/properties/lint';
import { runPropertiesCli } from '../src/properties/cli';
import { PROPERTY_KINDS } from '../src/properties/catalog';
import { doc, fakeCodeView, goodProp, req } from './helpers/property-fixtures';

const tmpDirs: string[] = [];
afterEach(() => {
  for (const d of tmpDirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

const SPEC = doc(
  req({
    impl: ['src/pay.ts:transfer'],
    criteria: ['At most 5 transfers a minute are accepted; an invalid amount is rejected with an error.'],
    properties: [goodProp()],
  })
);

function project(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'prop-ledger-'));
  tmpDirs.push(dir);
  fs.mkdirSync(path.join(dir, 'specs'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'specs', 'pay.md'), SPEC);
  fs.writeFileSync(path.join(dir, 'src', 'pay.ts'), 'export function transfer() {}\n');
  return dir;
}

const ledgerFile = (dir: string) => path.join(dir, 'specs', 'ledgers', 'REQ-PAY-001.yaml');
const lint = (dir: string, ctx: Omit<PropertyLintContext, 'projectRoot'> = {}) =>
  lintSpecSource('specs/pay.md', SPEC, { projectRoot: dir, ...ctx });
const ledgerFindings = (f: LintFinding[]) => f.filter((x) => x.code === 'prop_ledger_incomplete');

/** Write the skeleton through the CLI, then fill every open row with `value`. */
function fullLedger(dir: string, value = 'EXAMPLE — fixed case', codeView = null as ReturnType<typeof fakeCodeView> | null): Record<string, any> {
  expect(runPropertiesCli(['ledger', 'REQ-PAY-001', '--write'], { projectRoot: dir, codeView }).exitCode).toBe(0);
  const doc = YAML.parse(fs.readFileSync(ledgerFile(dir), 'utf-8'));
  for (const k of Object.keys(doc.criteria)) doc.criteria[k] = value;
  for (const t of Object.keys(doc.targets)) for (const k of Object.keys(doc.targets[t])) doc.targets[t][k] = value;
  for (const k of Object.keys(doc.signals)) doc.signals[k] = value;
  fs.writeFileSync(ledgerFile(dir), YAML.stringify(doc));
  return doc;
}

function reqProp007A1(): void {
  const dir = project();
  const none = ledgerFindings(lint(dir));
  expect(none).toHaveLength(1);
  expect(none[0]!.severity).toBe('error');
  expect(none[0]!.message).toMatch(/no ledger/);

  const doc = fullLedger(dir);
  delete doc.criteria.A1;
  delete doc.targets['src/pay.ts:transfer']['round-trip'];
  fs.writeFileSync(ledgerFile(dir), YAML.stringify(doc));
  const partial = ledgerFindings(lint(dir));
  expect(partial).toHaveLength(1);
  expect(partial[0]!.message).toContain('criteria/A1');
  expect(partial[0]!.message).toContain('targets/src/pay.ts:transfer/round-trip');
}

function reqProp007A2(): void {
  const dir = project();
  const doc = fullLedger(dir);
  const row = doc.targets['src/pay.ts:transfer'];
  const cases: Array<[string, RegExp]> = [
    ['', /empty/],
    ['NOT APPLICABLE', /no reason/],
    ['DOES NOT APPLY', /no reason/],
    ['MAYBE later', /unknown disposition/],
    ['COVERED BY P9', /P9.*not declared/],
    ['PROPERTY a draft that was never written', /names no declared property/],
  ];
  for (const [value, why] of cases) {
    row.idempotence = value;
    fs.writeFileSync(ledgerFile(dir), YAML.stringify(doc));
    const f = ledgerFindings(lint(dir));
    expect(f, value).toHaveLength(1);
    expect(f[0]!.message, value).toMatch(why);
  }
}

function reqProp007A3(): void {
  const dir = project();
  fullLedger(dir);
  expect(ledgerFindings(lint(dir))).toEqual([]);
  const doc = YAML.parse(fs.readFileSync(ledgerFile(dir), 'utf-8'));
  doc.criteria.A1 = 'PROPERTY P1';
  doc.targets['src/pay.ts:transfer'].conservation = 'APPLIES REQ-PAY-001.P1';
  doc.targets['src/pay.ts:transfer']['round-trip'] = 'DOES NOT APPLY — no inverse operation';
  fs.writeFileSync(ledgerFile(dir), YAML.stringify(doc));
  expect(ledgerFindings(lint(dir))).toEqual([]);

  // With an index, the target's code signals become required rows.
  const view = fakeCodeView([{ file: 'src/pay.ts', qname: 'transfer', source: 'function transfer(amount) { if (amount <= 0) throw new Error("x"); }' }]);
  const withCode = ledgerFindings(lint(dir, { codeView: view }));
  expect(withCode).toHaveLength(1);
  expect(withCode[0]!.message).toMatch(/signals\/(signature|validation|money)/);
  fullLedger(dir, 'EXAMPLE', view);
  expect(ledgerFindings(lint(dir, { codeView: view }))).toEqual([]);
}

function reqProp007A6(): void {
  const dir = project();
  const target = { file: 'src/pay.ts', qname: 'transfer', source: 'function transfer(amount) { if (amount <= 0) throw new Error("x"); }' };
  const alone = fakeCodeView([target]);
  fullLedger(dir, 'EXAMPLE — fixed case', alone);
  expect(ledgerFindings(lint(dir, { codeView: alone }))).toEqual([]);
  const rowsBefore = Object.keys(YAML.parse(fs.readFileSync(ledgerFile(dir), 'utf-8')).signals);

  // Another function starts calling the target, and another requirement's test reaches it.
  const used = fakeCodeView([
    target,
    { file: 'src/checkout.ts', qname: 'checkout', calls: ['src/pay.ts:transfer'] },
    { file: '__tests__/refund.test.ts', qname: 'reqRefund002A1', calls: ['src/pay.ts:transfer'] },
  ]);
  // The ledger written before is still complete: usage asks for no decision.
  expect(ledgerFindings(lint(dir, { codeView: used }))).toEqual([]);
  // Writing it again adds no row for the caller or the test.
  expect(runPropertiesCli(['ledger', 'REQ-PAY-001', '--write'], { projectRoot: dir, codeView: used }).exitCode).toBe(0);
  const rowsAfter = Object.keys(YAML.parse(fs.readFileSync(ledgerFile(dir), 'utf-8')).signals);
  expect(rowsAfter).toEqual(rowsBefore);
  expect(rowsAfter.some((k) => k.startsWith('callers:') || k.startsWith('tests:'))).toBe(false);

  // A caller or test row an older ledger holds is kept, and is not checked, even when empty.
  const doc = YAML.parse(fs.readFileSync(ledgerFile(dir), 'utf-8'));
  doc.signals['callers:src/pay.ts:transfer:src/checkout.ts:checkout'] = '';
  doc.signals['tests:src/pay.ts:transfer:__tests__/refund.test.ts:reqRefund002A1'] = 'COVERED BY P1';
  fs.writeFileSync(ledgerFile(dir), YAML.stringify(doc));
  expect(ledgerFindings(lint(dir, { codeView: used }))).toEqual([]);
  expect(runPropertiesCli(['ledger', 'REQ-PAY-001', '--write'], { projectRoot: dir, codeView: used }).exitCode).toBe(0);
  const kept = YAML.parse(fs.readFileSync(ledgerFile(dir), 'utf-8')).signals;
  expect(kept['tests:src/pay.ts:transfer:__tests__/refund.test.ts:reqRefund002A1']).toBe('COVERED BY P1');

  // A changed body is still a decision: a new code signal is a missing row.
  const changed = fakeCodeView([{ ...target, source: 'function transfer(amount) { if (amount <= 0) throw new Error("x"); state = "sent"; }' }]);
  expect(ledgerFindings(lint(dir, { codeView: changed })).length).toBeGreaterThan(0);
}

function reqProp007A4(): void {
  const dir = project();
  fs.mkdirSync(path.dirname(ledgerFile(dir)), { recursive: true });
  fs.writeFileSync(
    ledgerFile(dir),
    YAML.stringify({
      requirement: 'REQ-PAY-001',
      criteria: { A1: 'PROPERTY P1' },
      targets: { 'src/pay.ts:transfer': { idempotence: 'DOES NOT APPLY — not retried' } },
      signals: { 'author:extra': 'EXAMPLE' },
      critic: ['one dispute resolved'],
    })
  );
  const res = runPropertiesCli(['ledger', 'REQ-PAY-001', '--write'], { projectRoot: dir });
  expect(res.exitCode).toBe(0);
  expect(res.output).toMatch(/row\(s\) still need a disposition/);
  const doc = YAML.parse(fs.readFileSync(ledgerFile(dir), 'utf-8'));
  expect(doc.criteria.A1).toBe('PROPERTY P1');
  expect(doc.targets['src/pay.ts:transfer'].idempotence).toBe('DOES NOT APPLY — not retried');
  expect(Object.keys(doc.targets['src/pay.ts:transfer']).sort()).toEqual([...PROPERTY_KINDS].sort());
  expect(doc.signals['author:extra']).toBe('EXAMPLE');
  expect(Object.keys(doc.signals).some((k) => k.startsWith('spec:'))).toBe(true);
  expect(doc.critic).toEqual(['one dispute resolved']);
  // The check form lists what is still open and fails.
  const check = runPropertiesCli(['ledger', 'REQ-PAY-001'], { projectRoot: dir });
  expect(check.exitCode).toBe(1);
  expect(check.output).toMatch(/open\s+targets\/src\/pay\.ts:transfer\/round-trip — empty/);
}

function reqProp007A5(): void {
  const dir = project();
  fs.mkdirSync(path.dirname(ledgerFile(dir)), { recursive: true });
  fs.writeFileSync(ledgerFile(dir), 'criteria: [unclosed\n  A1: : :\n');
  const f = ledgerFindings(lint(dir));
  expect(f).toHaveLength(1);
  expect(f[0]!.message).toMatch(/not valid YAML/);
  expect(f[0]!.message).toContain('REQ-PAY-001.yaml');
  // A ledger that parses to a list is just as invalid.
  fs.writeFileSync(ledgerFile(dir), '- a\n- b\n');
  expect(ledgerFindings(lint(dir))[0]!.message).toMatch(/not valid YAML/);
}

describe('property ledger (REQ-PROP-007)', () => {
  it('REQ-PROP-007.A1: no ledger, or a missing row, is prop_ledger_incomplete naming the rows', reqProp007A1);
  it('REQ-PROP-007.A2: empty, reason-less, unknown or dangling dispositions are prop_ledger_incomplete', reqProp007A2);
  it('REQ-PROP-007.A3: a fully dispositioned ledger passes; code signals are required only with an index', reqProp007A3);
  it('REQ-PROP-007.A4: ledger --write keeps dispositions and author rows and adds every required row', reqProp007A4);
  it('REQ-PROP-007.A5: a ledger that is not valid YAML is reported, not a crash', reqProp007A5);
  it('REQ-PROP-007.A6: a new caller or test of a target asks for no ledger row; a changed body still does', reqProp007A6);
});
