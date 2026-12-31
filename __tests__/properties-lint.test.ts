/**
 * Property lint rules (PROP-DOC, REQ-PROP-002 … REQ-PROP-005, REQ-PROP-008).
 */
import { describe, it, expect, afterEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { lintSpecSource, type LintFinding } from '../src/spec-lint/lint';
import { PROPERTY_RULES, type PropertyLintContext } from '../src/properties/lint';
import { doc, fakeCodeView, goodProp, prop, req } from './helpers/property-fixtures';
import * as YAML from 'yaml';
import { assessReadinessFromFile } from '../src/spec-quality/readiness';
import { formatConfirm } from '../src/spec-depth/cases';
import { BUSINESS_SOURCES, harvestSignals, requirementSlice } from '../src/properties/harvest';
import { MarkdownSpecExtractor } from '../src/extraction/specs/markdown-spec-extractor';

const lint = (source: string, ctx: PropertyLintContext = {}) => lintSpecSource('specs/pay.md', source, ctx);
const byCode = (f: LintFinding[], code: string) => f.filter((x) => x.code === code);
const propCodes = (f: LintFinding[]) => f.filter((x) => x.code.startsWith('prop_')).map((x) => x.code);

const tmpDirs: string[] = [];
afterEach(() => {
  for (const d of tmpDirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

// ---------------------------------------------------------------- REQ-PROP-002

function reqProp002A1(): void {
  const missing = byCode(lint(doc(req())), 'prop_missing');
  expect(missing).toHaveLength(1);
  expect(missing[0]!.severity).toBe('error');
  expect(missing[0]!.specId).toBe('REQ-PAY-001');
}

function reqProp002A2(): void {
  const own = doc(req({ prose: 'properties: none — copy change only; nothing to quantify over' }));
  expect(byCode(lint(own), 'prop_missing')).toEqual([]);
  const fileLevel = doc(
    req() + '\n' + req({ id: 'REQ-PAY-002', title: 'Fees MUST post' }),
    'properties: none — glue code between two adapters'
  );
  expect(byCode(lint(fileLevel), 'prop_missing')).toEqual([]);
}

function reqProp002A3(): void {
  for (const source of [doc(req({ prose: 'properties: none' })), doc(req(), 'properties: none')]) {
    const missing = byCode(lint(source), 'prop_missing');
    expect(missing).toHaveLength(1);
    expect(missing[0]!.message).toMatch(/no reason/);
  }
}

function reqProp002A4(): void {
  expect(byCode(lint(doc(req({ properties: [goodProp()] }))), 'prop_missing')).toEqual([]);
  // A waived requirement is exempt from every other property rule, even an
  // invariant-worded criterion that would otherwise need covering.
  const waived = doc(req({ prose: 'properties: none — glue', criteria: ['A balance never goes below zero; an invalid one is rejected.'] }));
  expect(propCodes(lint(waived))).toEqual([]);
}

// ---------------------------------------------------------------- REQ-PROP-003

function reqProp003A1(): void {
  const unknown = byCode(lint(doc(req({ properties: [goodProp(undefined, { kind: 'commutative' })] }))), 'prop_kind_unknown');
  expect(unknown).toHaveLength(1);
  expect(unknown[0]!.specId).toBe('REQ-PAY-001.P1');
  const noKind = prop('REQ-PAY-001.P1', 'For every transfer the ledger balances.', {
    target: 'src/pay.ts:transfer', inputs: 'amount 1..10', oracle: 'debits == credits', covers: 'A1',
  });
  expect(byCode(lint(doc(req({ properties: [noKind] }))), 'prop_kind_unknown')).toHaveLength(1);
  const stateful = goodProp(undefined, { kind: 'stateful', model: 'open/closed flag' });
  const s = byCode(lint(doc(req({ properties: [stateful] }))), 'prop_kind_unknown');
  expect(s).toHaveLength(1);
  expect(s[0]!.message).toMatch(/commands/);
  const full = goodProp(undefined, { kind: 'stateful', model: 'open/closed flag', commands: 'open, close, post' });
  expect(byCode(lint(doc(req({ properties: [full] }))), 'prop_kind_unknown')).toEqual([]);
}

function reqProp003A2(): void {
  const noInputs = prop('REQ-PAY-001.P1', 'For every transfer the ledger balances.', {
    kind: 'conservation', target: 'src/pay.ts:transfer', oracle: 'sum(debits) == sum(credits)', covers: 'A1',
  });
  expect(byCode(lint(doc(req({ properties: [noInputs] }))), 'prop_inputs_missing')).toHaveLength(1);
  const empty = goodProp(undefined, { inputs: '' });
  expect(byCode(lint(doc(req({ properties: [empty] }))), 'prop_inputs_missing')).toHaveLength(1);
}

function reqProp003A3(): void {
  for (const inputs of ['amount as a decimal; two open accounts', 'payee name string', 'amount QUESTION']) {
    const f = byCode(lint(doc(req({ properties: [goodProp(undefined, { inputs })] }))), 'prop_inputs_missing');
    expect(f, inputs).toHaveLength(1);
  }
  for (const inputs of [
    'amount 0.01..1e9 at 2 dp',
    'payee name string of length 1..70',
    'currency in {EUR, USD}',
    'two distinct open accounts',
  ]) {
    expect(byCode(lint(doc(req({ properties: [goodProp(undefined, { inputs })] }))), 'prop_inputs_missing'), inputs).toEqual([]);
  }
}

function reqProp003A4(): void {
  const bothSides = goodProp(undefined, { oracle: 'transfer(a, b, x) == transfer(a, b, x)' });
  const f = byCode(lint(doc(req({ properties: [bothSides] }))), 'prop_oracle_tautology');
  expect(f).toHaveLength(1);
  expect(f[0]!.severity).toBe('error');
  const viaTarget = goodProp(undefined, { oracle: 'transfer(a, b, x).total == transfer(a, b, x).debits + 0' });
  expect(byCode(lint(doc(req({ properties: [viaTarget] }))), 'prop_oracle_tautology')).toHaveLength(1);
  const identical = goodProp(undefined, { oracle: 'balance(a) == balance(a)' });
  expect(byCode(lint(doc(req({ properties: [identical] }))), 'prop_oracle_tautology')).toHaveLength(1);
  // Calling the target on both sides with DIFFERENT inputs is the shape of an
  // idempotence or metamorphic oracle, not a tautology.
  for (const oracle of ['transfer(transfer(s)) == transfer(s)', 'transfer(scale(x, 2)) == 2 * transfer(x)']) {
    expect(byCode(lint(doc(req({ properties: [goodProp(undefined, { oracle })] }))), 'prop_oracle_tautology'), oracle).toEqual([]);
  }
}

function reqProp003A5(): void {
  const restated = goodProp(undefined, { oracle: 'For every accepted transfer, total debits equal total credits plus the fee' });
  expect(byCode(lint(doc(req({ properties: [restated] }))), 'prop_oracle_tautology')).toHaveLength(1);
  expect(byCode(lint(doc(req({ properties: [goodProp()] }))), 'prop_oracle_tautology')).toEqual([]);
}

function reqProp003A6(): void {
  const noOracle = prop('REQ-PAY-001.P1', 'For every transfer the ledger balances.', {
    kind: 'conservation', target: 'src/pay.ts:transfer', inputs: 'amount 1..10', covers: 'A1',
  });
  const f = byCode(lint(doc(req({ properties: [noOracle] }))), 'prop_oracle_tautology');
  expect(f).toHaveLength(1);
  expect(f[0]!.message).toMatch(/no oracle/);
}

// ---------------------------------------------------------------- REQ-PROP-004

function reqProp004A1(): void {
  const criteria = ['A balance never goes below the overdraft limit.', 'An invalid amount is rejected with an error.'];
  const uncovered = byCode(lint(doc(req({ criteria, properties: [goodProp(undefined, { covers: 'A2' })] }))), 'prop_uncovered_invariant');
  expect(uncovered.map((f) => f.specId)).toEqual(['REQ-PAY-001.A1']);
  expect(uncovered[0]!.severity).toBe('error');
  expect(byCode(lint(doc(req({ criteria, properties: [goodProp(undefined, { covers: 'A1' })] }))), 'prop_uncovered_invariant')).toEqual([]);
}

function reqProp004A2(): void {
  const dup = byCode(lint(doc(req({ properties: [goodProp('REQ-PAY-001.P1'), goodProp('REQ-PAY-001.P2')] }))), 'prop_duplicate');
  expect(dup).toHaveLength(1);
  expect(dup[0]!.severity).toBe('warning');
  expect(dup[0]!.specId).toBe('REQ-PAY-001.P2');
}

function reqProp004A3(): void {
  const twelve = Array.from({ length: 12 }, (_, i) =>
    goodProp(`REQ-PAY-001.P${i + 1}`, { oracle: `sum(debits) == sum(credits) + fee * ${i + 1}` })
  );
  const findings = lint(doc(req({ properties: twelve })));
  expect(byCode(findings, 'prop_excess')).toEqual([]);
  expect(findings.filter((f) => /more than \d+ properties|split the requirement/i.test(f.message))).toEqual([]);
  expect(PROPERTY_RULES as readonly string[]).not.toContain('prop_excess');
}

// ---------------------------------------------------------------- REQ-PROP-005

const VIEW = fakeCodeView([
  { file: 'src/pay.ts', qname: 'transfer', calls: ['src/pay.ts:post'] },
  { file: 'src/pay.ts', qname: 'post', calls: ['src/ledger.ts:write'] },
  { file: 'src/ledger.ts', qname: 'write', calls: ['src/ledger.ts:flush'] },
  { file: 'src/ledger.ts', qname: 'flush' },
  { file: 'src/over.ts', qname: 'charge' },
  { file: 'src/over.ts', qname: 'charge' },
  { file: 'src/far.ts', qname: 'island' },
]);
const IMPL = ['src/pay.ts:transfer'];

function reqProp005A1(): void {
  for (const target of ['src/pay.ts:nothere', 'src/over.ts:charge', 'not a target']) {
    const f = byCode(lint(doc(req({ impl: IMPL, properties: [goodProp(undefined, { target })] })), { codeView: VIEW }), 'prop_target_unresolved');
    expect(f, target).toHaveLength(1);
  }
  const ok = lint(doc(req({ impl: IMPL, properties: [goodProp()] })), { codeView: VIEW });
  expect(byCode(ok, 'prop_target_unresolved')).toEqual([]);
}

function reqProp005A2(): void {
  const f = lint(doc(req({ impl: IMPL, properties: [goodProp(undefined, { target: 'new:src/fx.ts:convert' })] })), { codeView: VIEW });
  expect(byCode(f, 'prop_target_unresolved')).toEqual([]);
  expect(byCode(f, 'prop_target_unrelated')).toEqual([]);
}

function reqProp005A3(): void {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'prop-noindex-'));
  tmpDirs.push(dir);
  fs.mkdirSync(path.join(dir, 'src'));
  fs.writeFileSync(path.join(dir, 'src', 'pay.ts'), 'export function transfer() {}\n');
  const missing = byCode(lint(doc(req({ properties: [goodProp(undefined, { target: 'src/gone.ts:transfer' })] })), { projectRoot: dir }), 'prop_target_unresolved');
  expect(missing).toHaveLength(1);
  expect(missing[0]!.message).toMatch(/does not exist/);
  // The file exists: no unresolved, and no hop check without an index.
  const far = lint(doc(req({ impl: ['src/other.ts:x'], properties: [goodProp()] })), { projectRoot: dir });
  expect(byCode(far, 'prop_target_unresolved')).toEqual([]);
  expect(byCode(far, 'prop_target_unrelated')).toEqual([]);
}

function reqProp005A4(): void {
  for (const target of ['src/far.ts:island', 'src/ledger.ts:flush']) {
    const f = byCode(lint(doc(req({ impl: IMPL, properties: [goodProp(undefined, { target })] })), { codeView: VIEW }), 'prop_target_unrelated');
    expect(f, target).toHaveLength(1);
  }
}

function reqProp005A5(): void {
  for (const target of ['src/pay.ts:post', 'src/ledger.ts:write']) {
    const f = byCode(lint(doc(req({ impl: IMPL, properties: [goodProp(undefined, { target })] })), { codeView: VIEW }), 'prop_target_unrelated');
    expect(f, target).toEqual([]);
  }
  // Either direction: an implementation's caller is related too.
  const f = byCode(lint(doc(req({ impl: ['src/ledger.ts:write'], properties: [goodProp()] })), { codeView: VIEW }), 'prop_target_unrelated');
  expect(f).toEqual([]);
}

// ---------------------------------------------------------------- REQ-PROP-008

const MONEY_VIEW = fakeCodeView([
  { file: 'src/pay.ts', qname: 'transfer', source: 'export function transfer(from: Account, to: Account, amount: Decimal) {\n  from.balance -= amount;\n}' },
  { file: 'src/text.ts', qname: 'slugify', source: 'export function slugify(s: string) {\n  return s.toLowerCase();\n}' },
]);

function reqProp008A1(): void {
  const f = byCode(lint(doc(req({ impl: IMPL, properties: [goodProp()] })), { codeView: MONEY_VIEW }), 'prop_business_missing');
  expect(f).toHaveLength(1);
  expect(f[0]!.severity).toBe('error');
  expect(f[0]!.message).toMatch(/money/);
}

function reqProp008A2(): void {
  const tagged = lint(doc(req({ impl: IMPL, properties: [goodProp(undefined, { tags: 'business' })] })), { codeView: MONEY_VIEW });
  expect(byCode(tagged, 'prop_business_missing')).toEqual([]);
  const plain = lint(
    doc(req({ impl: ['src/text.ts:slugify'], properties: [goodProp(undefined, { target: 'src/text.ts:slugify', oracle: 'out == out.toLowerCase()' })] })),
    { codeView: MONEY_VIEW }
  );
  expect(byCode(plain, 'prop_business_missing')).toEqual([]);
}

function reqProp008A3(): void {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'prop008-'));
  try {
    const source = doc(req({ impl: IMPL, properties: [goodProp()] }));
    const signals = (value: (key: string) => string): void => {
      const business = harvestSignals(requirementSlice(new MarkdownSpecExtractor('specs/pay.md', source).extract(), source, 'REQ-PAY-001')!, { codeView: MONEY_VIEW })
        .signals.filter((s) => BUSINESS_SOURCES.has(s.source));
      expect(business.length).toBeGreaterThan(1);
      fs.mkdirSync(path.join(dir, 'specs', 'ledgers'), { recursive: true });
      fs.writeFileSync(path.join(dir, 'specs', 'ledgers', 'REQ-PAY-001.yaml'), YAML.stringify({ requirement: 'REQ-PAY-001', signals: Object.fromEntries(business.map((s) => [s.key, value(s.key)])) }));
    };
    const run = () => lint(source, { codeView: MONEY_VIEW, projectRoot: dir });
    // Every money signal ruled out with a specific reason: no error, one warning that names the first.
    signals(() => 'DOES NOT APPLY — the word is the name of a column in a report, read as text');
    expect(byCode(run(), 'prop_business_missing')).toEqual([]);
    const ruled = byCode(run(), 'prop_business_ruled_out');
    expect(ruled).toHaveLength(1);
    expect(ruled[0]!.severity).toBe('warning');
    expect(ruled[0]!.message).toContain('the name of a column in a report');
    expect(ruled[0]!.message).toContain('approval 1');
    // One signal left open, or covered by a property that is not tagged: still the error.
    let n = 0;
    signals(() => (n++ === 0 ? 'COVERED BY P1' : 'DOES NOT APPLY — the word is the name of a column in a report, read as text'));
    expect(byCode(run(), 'prop_business_missing')).toHaveLength(1);
    // A reason that says nothing rules nothing out.
    signals(() => 'DOES NOT APPLY — n/a');
    expect(byCode(run(), 'prop_business_missing')).toHaveLength(1);
    // No ledger: the error, as before.
    fs.rmSync(path.join(dir, 'specs'), { recursive: true, force: true });
    expect(byCode(run(), 'prop_business_missing')).toHaveLength(1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function reqProp008A4(): void {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'prop008b-'));
  try {
    const source = doc(req({ impl: IMPL, properties: [goodProp()] }));
    fs.mkdirSync(path.join(dir, 'specs', 'ledgers'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'specs', 'pay.md'), source);
    const business = harvestSignals(requirementSlice(new MarkdownSpecExtractor('specs/pay.md', source).extract(), source, 'REQ-PAY-001')!, { codeView: MONEY_VIEW })
      .signals.filter((s) => BUSINESS_SOURCES.has(s.source));
    fs.writeFileSync(
      path.join(dir, 'specs', 'ledgers', 'REQ-PAY-001.yaml'),
      YAML.stringify({ requirement: 'REQ-PAY-001', signals: Object.fromEntries(business.map((s) => [s.key, 'DOES NOT APPLY — the word is the name of a column in a report, read as text'])) }),
    );
    const confirm = assessReadinessFromFile(dir, 'REQ-PAY-001', new Set(), MONEY_VIEW).confirm;
    const entry = confirm.find((c) => c.value === 'no business property');
    expect(entry, JSON.stringify(confirm)).toBeDefined();
    expect(entry!.where).toContain('the name of a column in a report');
    expect(formatConfirm(confirm).join('\n')).toContain('- no business property — ');
    // With a business tag there is nothing to confirm on this account.
    fs.writeFileSync(path.join(dir, 'specs', 'pay.md'), doc(req({ impl: IMPL, properties: [goodProp(undefined, { tags: 'business' })] })));
    expect(assessReadinessFromFile(dir, 'REQ-PAY-001', new Set(), MONEY_VIEW).confirm.some((c) => c.value === 'no business property')).toBe(false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

describe('property lint — presence and waiver (REQ-PROP-002)', () => {
  it('REQ-PROP-002.A1: a requirement with no property and no waiver is prop_missing', reqProp002A1);
  it('REQ-PROP-002.A2: a requirement-level or frontmatter waiver with a reason clears prop_missing', reqProp002A2);
  it('REQ-PROP-002.A3: properties: none with no reason is still prop_missing', reqProp002A3);
  it('REQ-PROP-002.A4: one property clears prop_missing; a waived requirement is exempt from the other rules', reqProp002A4);
});

describe('property lint — kind, inputs, oracle (REQ-PROP-003)', () => {
  it('REQ-PROP-003.A1: an unknown kind, or stateful without model and commands, is prop_kind_unknown', reqProp003A1);
  it('REQ-PROP-003.A2: missing or empty inputs is prop_inputs_missing', reqProp003A2);
  it('REQ-PROP-003.A3: an unbounded numeric or string clause or a QUESTION is prop_inputs_missing', reqProp003A3);
  it('REQ-PROP-003.A4: an oracle calling the target on both sides, or with identical sides, is prop_oracle_tautology', reqProp003A4);
  it('REQ-PROP-003.A5: an oracle that restates the statement is prop_oracle_tautology', reqProp003A5);
  it('REQ-PROP-003.A6: a missing oracle is prop_oracle_tautology', reqProp003A6);
});

describe('property lint — coverage and count (REQ-PROP-004)', () => {
  it('REQ-PROP-004.A1: an invariant criterion no property covers is prop_uncovered_invariant', reqProp004A1);
  it('REQ-PROP-004.A2: two properties with the same target, kind and oracle warn prop_duplicate', reqProp004A2);
  it('REQ-PROP-004.A3: no lint rule caps the number of properties', reqProp004A3);
});

describe('property lint — targets against the graph (REQ-PROP-005)', () => {
  it('REQ-PROP-005.A1: a target matching no symbol or several is prop_target_unresolved', reqProp005A1);
  it('REQ-PROP-005.A2: a new: target is exempt from both target rules', reqProp005A2);
  it('REQ-PROP-005.A3: without an index only a missing target file is unresolved', reqProp005A3);
  it('REQ-PROP-005.A4: a target more than two hops from every implementation is prop_target_unrelated', reqProp005A4);
  it('REQ-PROP-005.A5: a target within two hops in either direction passes', reqProp005A5);
});

describe('property lint — business properties (REQ-PROP-008)', () => {
  it('REQ-PROP-008.A1: money in a target with no business property is prop_business_missing', reqProp008A1);
  it('REQ-PROP-008.A2: a business tag clears it, and plain targets are not asked for one', reqProp008A2);
  it('REQ-PROP-008.A4: a ruled-out business signal is among the values approval 1 confirms', reqProp008A4);
  it('REQ-PROP-008.A3: a ledger that rules out every business signal with a reason turns the error into a warning', reqProp008A3);
});
