/**
 * The depth contract, part two (DEPTH-DOC, REQ-DEPTH-008..011): every rule
 * reaches a property or a written reason, ledger reasons are specific, tests
 * hold each example's codes, a requirement with several refusal codes says
 * which one wins, and a project may require `depth: full`.
 *
 * Each rule here closes a gap a real Gemini run exposed on 2026-12-30.
 */
import { describe, it, expect, afterEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { formatLintReport, lintSpecSource, lintSpecs, nextAction, propertyHint } from '../src/spec-lint/lint';
import { PROPERTY_RULES } from '../src/properties/lint';
import { dispositionProblem } from '../src/properties/ledger';
import { checkExampleValues, checkVerifiesCoverage } from '../src/spec-quality/postcheck';
import * as YAML from 'yaml';
import { derivedDispositions, runPropertiesCli } from '../src/properties/cli';
import { requirementSlice } from '../src/properties/harvest';
import { MarkdownSpecExtractor } from '../src/extraction/specs/markdown-spec-extractor';
import { assessReadinessFromFile, formatEvidencePlan } from '../src/spec-quality/readiness';
import { formatConfirm } from '../src/spec-depth/cases';
import { recordApproval } from '../src/lifecycle/approve';
import { runStart } from '../src/lifecycle/start';

const tmpDirs: string[] = [];
afterEach(() => {
  for (const d of tmpDirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});
function project(files: Record<string, string>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'spec-depth-evidence-'));
  tmpDirs.push(dir);
  for (const [rel, body] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), body);
  }
  return dir;
}

interface Options {
  depth?: string | null;
  rules?: string[];
  /** Lines placed in the requirement's body, before `## Acceptance`. */
  body?: string[];
  property?: string | null;
  inputs?: string;
  examples?: string[];
}

const RULES = ['R1: The amount is from 0.01 to 50000.00 EUR.', 'R2: An amount outside that range is refused with the code `AMOUNT_OUT_OF_RANGE`.'];
const EXAMPLES = [
  'E1 (R1): given a source of 100.00; when the customer transfers 0.01; then the source is 99.99',
  'E2 (R2): given a source of 60000.00; when the customer transfers 50000.01; then it is refused with `AMOUNT_OUT_OF_RANGE`',
];

/** One `depth: full` requirement, REQ-T-001, with one property covering A1 unless told otherwise. */
function spec(o: Options = {}): string {
  const depth = o.depth === undefined ? 'full' : o.depth;
  const property = o.property === undefined ? 'covers: A1' : o.property;
  return [
    '---', 'id: T-DOC', 'title: Transfers', ...(depth === null ? [] : [`depth: ${depth}`]), '---', '',
    '<!-- id: T-DOC -->', '# Transfers', '', 'Non-goals: scheduled transfers. Test plan: one test per criterion.', '',
    '<!-- id: REQ-T-001 -->', '## A customer MUST be able to transfer money', '',
    '## Intent', '- actor: a customer', '- trigger: the customer confirms a transfer', '- outcome: the money has moved once', '- out of scope: scheduled transfers', '',
    '## Rules', ...(o.rules ?? RULES).map((r) => `- ${r}`), '',
    '## Data', '- amount: decimal; 0.01..50000.00; 2 dp; EUR', '',
    '## Examples', ...(o.examples ?? EXAMPLES).map((e) => `- ${e}`), '',
    ...(o.body ?? []),
    ...(property === null ? ['properties: none — glue code'] : []),
    '',
    '## Acceptance',
    '<!-- id: REQ-T-001.A1 -->', '- A transfer of 0.01 and a transfer of 50000.00 each succeed (rules: R1)',
    '<!-- id: REQ-T-001.A2 -->', '- A transfer of 0.00 is refused with `AMOUNT_OUT_OF_RANGE` (rules: R2)',
    '',
    ...(property === null
      ? []
      : [
          '## Properties', '<!-- id: REQ-T-001.P1 -->',
          '- For every amount in range, the transfer is accepted.',
          '  kind: total', '  target: new:src/pay/transfer.ts:transfer',
          `  inputs: ${o.inputs ?? 'amount 0.01..50000.00 at 2 dp'}`,
          "  oracle: result.accepted == true", `  ${property}`, '',
        ]),
  ].join('\n');
}

const of = (source: string, code: string) => lintSpecSource('specs/t.md', source).filter((f) => f.code === code);

// ---------------------------------------------------------------- REQ-DEPTH-008

function reqDepth008A1(): void {
  const unreached = of(spec(), 'depth_rule_no_property');
  expect(unreached).toHaveLength(1);
  expect(unreached[0]!.message).toContain('rule R2');
  expect(unreached[0]!.severity).toBe('error');
  expect(unreached[0]!.hint).toContain('examples only: R2');
  // covering A2 is not enough: the property never mentions R2's code
  const broad = of(spec({ property: 'covers: A1, A2' }), 'depth_rule_no_property');
  expect(broad).toHaveLength(1);
  expect(broad[0]!.message).toContain('P1');
  expect(broad[0]!.message).toContain('AMOUNT_OUT_OF_RANGE');
  // a requirement that waives properties is not asked for them
  expect(of(spec({ property: null }), 'depth_rule_no_property')).toHaveLength(0);
}

function reqDepth008A2(): void {
  const withLine = (line: string) => spec({ body: [line, ''] });
  const good = withLine('examples only: R2 — one fixed code, pinned by A2');
  expect(of(good, 'depth_rule_no_property')).toHaveLength(0);
  expect(of(good, 'depth_examples_only_invalid')).toHaveLength(0);
  const empty = withLine('examples only: R2 — n/a');
  expect(of(empty, 'depth_examples_only_invalid')).toHaveLength(1);
  expect(of(empty, 'depth_rule_no_property')).toHaveLength(1); // an empty reason exempts nothing
  const unknown = of(withLine('examples only: R9 — one fixed code, pinned by A2'), 'depth_unknown_rule');
  expect(unknown).toHaveLength(1);
  expect(unknown[0]!.message).toContain('R9');
}

function reqDepth008A3(): void {
  const props = new Set(['REQ-T-001.P1']);
  const strict = (v: string) => dispositionProblem(v, 'REQ-T-001', props, true);
  const loose = (v: string) => dispositionProblem(v, 'REQ-T-001', props);
  // what Gemini wrote eight times, and what the ledger used to accept
  expect(strict('EXAMPLE: not applicable')).toMatch(/specific reason/);
  expect(strict('EXAMPLE')).toMatch(/specific reason/);
  expect(strict('DOES NOT APPLY — n/a')).toMatch(/specific reason/);
  expect(strict('EXAMPLE — one fixed cut-off date')).toBeNull();
  expect(strict('PROPERTY P1')).toBeNull();
  expect(loose('EXAMPLE')).toBeNull();
  expect(loose('EXAMPLE: not applicable')).toBeNull();
}

/** What both low-effort Gemini runs wrote on 2026-12-30: one property over every refusal criterion. */
function reqDepth008A4(): void {
  const codes = ['POINTS_BELOW_MINIMUM', 'POINTS_ABOVE_MAXIMUM', 'POINTS_NOT_MULTIPLE', 'INSUFFICIENT_POINTS', 'DISCOUNT_EXCEEDS_LIMIT', 'ORDER_TOO_SMALL', 'ACCOUNT_NOT_ACTIVE'];
  const build = (properties: string[]) => [
    '---', 'id: L-DOC', 'depth: full', '---', '', '<!-- id: L-DOC -->', '# Loyalty', '', 'Non-goals: earning points. Test plan: one test per criterion.', '',
    '<!-- id: REQ-L-001 -->', '## A customer MUST be able to redeem points', '',
    '## Intent', '- actor: a customer', '- trigger: checkout', '- outcome: points become a discount', '- out of scope: earning points', '',
    '## Rules', ...codes.map((c, i) => `- R${i + 1}: A request that breaks limit ${i + 2} is refused with \`${c}\`.`),
    '- R8: A refused request changes nothing.', '- R9: When more than one rule is broken, the first failing check in the order R1 to R7 gives the code.', '',
    '## Data', '- points: integer; 500..20000', '',
    '## Examples', '- E1 (R1): given 2000 points; when 400 are redeemed; then it is refused with `POINTS_BELOW_MINIMUM`', '- E2 (R2): given 30000 points; when 20100 are redeemed; then it is refused with `POINTS_ABOVE_MAXIMUM`', '',
    'examples only: R9 — one fixed order of seven checks, pinned by A8', '',
    '## Acceptance',
    ...codes.flatMap((c, i) => [`<!-- id: REQ-L-001.A${i + 1} -->`, `- Breaking limit ${i + 2} with 500 or 20000 points in play is refused with \`${c}\` (rules: R${i + 1}, R8)`]),
    '<!-- id: REQ-L-001.A8 -->', '- A request that breaks limits 2 and 3 is refused with `POINTS_BELOW_MINIMUM` (rules: R9)', '',
    '## Properties', ...properties, '',
  ].join('\n');
  const broadProperty = [
    '<!-- id: REQ-L-001.P1 -->', '- For every refused request, the balance is unchanged.', '  kind: invariant', '  target: new:src/l.ts:redeem',
    '  inputs: points 0..30000', '  oracle: balanceAfter == balanceBefore', '  covers: A1, A2, A3, A4, A5, A6, A7',
  ];
  const unreached = lintSpecSource('specs/l.md', build(broadProperty)).filter((f) => f.code === 'depth_rule_no_property');
  // R8 has no value of its own, so `covers` alone reaches it; the seven code rules are not reached
  expect(unreached.map((f) => f.message.match(/rule (R\d+)/)![1])).toEqual(['R1', 'R2', 'R3', 'R4', 'R5', 'R6', 'R7']);
  for (const [i, f] of unreached.entries()) {
    expect(f.message).toContain('P1');
    expect(f.message).toContain(codes[i]!);
    expect(f.hint).toContain(codes[i]!);
  }
  const second = [
    '<!-- id: REQ-L-001.P2 -->', '- For every request below 500 points, the request is refused with POINTS_BELOW_MINIMUM.', '  kind: total', '  target: new:src/l.ts:redeem',
    '  inputs: points 0..499', "  oracle: result.code == 'POINTS_BELOW_MINIMUM'", '  covers: A1',
  ];
  expect(lintSpecSource('specs/l.md', build([...broadProperty, ...second])).filter((f) => f.code === 'depth_rule_no_property')).toHaveLength(6);
}

function reqDepth008A5(): void {
  const undeclared = of(spec({ inputs: 'amount 0.01..50000.00; balance 0.00..999999.00; repeats 2..5' }), 'depth_property_input_undeclared');
  expect(undeclared).toHaveLength(1);
  expect(undeclared[0]!.message).toContain('balance');
  expect(undeclared[0]!.severity).toBe('warning');
  // with no data field there is nothing to compare against
  const noData = spec({ inputs: 'balance 0.00..999999.00' }).replace('- amount: decimal; 0.01..50000.00; 2 dp; EUR', '- none — the clock is the only input');
  expect(of(noData, 'depth_property_input_undeclared')).toHaveLength(0);
}

// ---------------------------------------------------------------- REQ-DEPTH-009

function reqDepth009A1(): void {
  const source = spec({ body: ['verifies:', '  - __tests__/t.test.ts:refusesAboveTheLimit', ''] });
  const test = (extra: string) =>
    project({ '__tests__/t.test.ts': `function refusesAboveTheLimit() { expect(1).toBe(1); ${extra} }\nit('REQ-T-001.A2 REQ-T-001.E1 REQ-T-001.E2', refusesAboveTheLimit);\n` });
  const missing = checkExampleValues(test(''), source, 'REQ-T-001');
  expect(missing).toHaveLength(1);
  expect(missing[0]!.message).toContain('REQ-T-001.E2');
  expect(missing[0]!.message).toContain('AMOUNT_OUT_OF_RANGE');
  expect(checkExampleValues(test("expect(r.error).toBe('AMOUNT_OUT_OF_RANGE');"), source, 'REQ-T-001')).toEqual([]);
  // a backticked phrase with a space is a quoted input, never asked for
  const quoted = spec({
    body: ['verifies:', '  - __tests__/t.test.ts:refusesAboveTheLimit', ''],
    examples: [EXAMPLES[0]!, 'E2 (R2): given a source of 9.00; when the customer transfers 9.50; then the input `amount 0.01` is shown, `orderTotalEur` stays `20.00` and 0.00 moves'],
  });
  expect(checkExampleValues(test(''), quoted, 'REQ-T-001')).toEqual([]);
}

function reqDepth009A2(): void {
  const root = project({ '__tests__/t.test.ts': "function t() {}\nit('REQ-T-001.A1', t);\n" });
  const body = ['verifies:', '  - __tests__/t.test.ts:t', ''];
  expect(checkExampleValues(root, spec({ body, depth: null }), 'REQ-T-001')).toEqual([]);
  expect(checkExampleValues(root, spec({ body, examples: [] }), 'REQ-T-001')).toEqual([]);
}

// ---------------------------------------------------------------- REQ-DEPTH-010

const TWO_CODES = ['R1: An amount below 0.01 is refused with the code `AMOUNT_TOO_LOW`.', 'R2: An amount above 50000.00 is refused with the code `AMOUNT_TOO_HIGH`.'];

function reqDepth010A1(): void {
  const unstated = of(spec({ rules: TWO_CODES }), 'depth_precedence_unstated');
  expect(unstated).toHaveLength(1);
  expect(unstated[0]!.severity).toBe('error');
  expect(unstated[0]!.question).toContain('which');
  expect(unstated[0]!.message).toContain('AMOUNT_TOO_LOW');
  const stated = spec({ rules: [...TWO_CODES, 'R3: When more than one rule is broken, the first failing check in the order R1, R2 gives the code.'] });
  expect(of(stated, 'depth_precedence_unstated')).toHaveLength(0);
}

function reqDepth010A2(): void {
  expect(of(spec(), 'depth_precedence_unstated')).toHaveLength(0); // 1 refusal code
  const states = spec({ rules: ['R1: A transfer starts as `NOT_STARTED`.', 'R2: A transfer of 0.01 or more moves to `IN_PROGRESS`.'] });
  expect(of(states, 'depth_precedence_unstated')).toHaveLength(0); // 2 states, no refusal word
}

// ---------------------------------------------------------------- REQ-DEPTH-011

function lintIn(config: string | null, depth: string | null) {
  const files: Record<string, string> = { 'specs/t.md': spec({ depth, property: null }) };
  if (config !== null) files['specship.config.json'] = config;
  const root = project(files);
  const report = lintSpecs(['specs/t.md'], { projectRoot: root, resolveRequirementCommits: false });
  const undeclared = report.files[0]!.findings.filter((f) => f.code === 'spec_depth_undeclared');
  return { report, undeclared, depthFindings: report.files[0]!.findings.filter((f) => f.code.startsWith('depth_') || f.code === 'spec_depth_undeclared') };
}

function reqDepth011A1(): void {
  const required = lintIn('{ "spec": { "depth": "required" } }', null);
  expect(required.undeclared.map((f) => f.severity)).toEqual(['error']);
  expect(required.report.hasErrors).toBe(true);
  const legacy = lintIn('{ "spec": { "depth": "required" } }', 'legacy — written before DEPTH-DOC');
  expect(legacy.depthFindings).toEqual([]);
}

function reqDepth011A2(): void {
  for (const config of ['{ "spec": { "depth": "optional" } }', null, '{ not json', '{ "spec": { "depth": "always" } }']) {
    const r = lintIn(config, null);
    expect(r.undeclared.map((f) => f.severity), String(config)).toEqual(['warning']);
    expect(r.report.files[0]!.findings.filter((f) => f.severity === 'error' && f.code === 'spec_depth_undeclared')).toEqual([]);
  }
}

// ---------------------------------------------------------------- REQ-DEPTH-012

function reportOf(source: string, extra: Record<string, string> = {}) {
  const root = project({ 'specs/t.md': source, ...extra });
  const report = lintSpecs(['specs/t.md'], { projectRoot: root, resolveRequirementCommits: false });
  return { report, text: formatLintReport(report), errors: report.files[0]!.findings.filter((f) => f.severity === 'error') };
}

function reqDepth012A1(): void {
  // 2 errors with a question (no intent, an unbounded field) and 3 without
  // (a missing ledger, a rule no property reaches, an uncovered boundary).
  const source = spec({ rules: [...RULES, 'R3: The fee is 2.50 EUR.'], body: [] })
    .replace('- actor: a customer\n- trigger: the customer confirms a transfer\n- outcome: the money has moved once\n- out of scope: scheduled transfers\n', '- actor: a customer\n')
    .replace('- amount: decimal; 0.01..50000.00; 2 dp; EUR', '- amount: decimal; 0.01..50000.00; 2 dp; EUR\n- fee: decimal');
  const { report, text, errors } = reportOf(source);
  const ask = errors.filter((f) => f.question).length;
  const fix = errors.length - ask;
  expect(ask).toBeGreaterThanOrEqual(2);
  expect(fix).toBeGreaterThanOrEqual(3);
  expect(report.next).toEqual({ fixNow: fix, askDeveloper: ask, instruction: expect.any(String) });
  expect(report.next!.instruction).toContain(String(fix));
  expect(report.next!.instruction).toContain(String(ask));
  expect(report.next!.instruction).toContain('Do not stop');
  expect(text.split('\n').at(-1)!.startsWith('Next:')).toBe(true);
  // the exact counts of the spec's example: 3 to fix now, 2 for the developer
  expect(nextAction([
    ...[1, 2, 3].map((n) => ({ code: `x${n}`, severity: 'error' as const, filePath: 'a.md', message: 'm' })),
    ...[1, 2].map((n) => ({ code: `q${n}`, severity: 'error' as const, filePath: 'a.md', message: 'm', question: 'which?' })),
    { code: 'w', severity: 'warning' as const, filePath: 'a.md', message: 'm' },
  ])).toMatchObject({ fixNow: 3, askDeveloper: 2 });
}

function reqDepth012A2(): void {
  const onlyQuestions = nextAction([1, 2].map((n) => ({ code: `q${n}`, severity: 'error' as const, filePath: 'a.md', message: 'm', question: 'which?' })))!;
  expect(onlyQuestions.fixNow).toBe(0);
  expect(onlyQuestions.instruction).toContain('not ready');
  expect(onlyQuestions.instruction).not.toContain('Do not stop');
  // no error, no next entry, no Next: line
  expect(nextAction([{ code: 'w', severity: 'warning', filePath: 'a.md', message: 'm' }])).toBeUndefined();
  const clean = reportOf(spec({ property: null, depth: 'legacy — fixture' }));
  expect(clean.report.next).toBeUndefined();
  expect(clean.text.split('\n').filter((l) => l.startsWith('Next:'))).toHaveLength(0);
}

function reqDepth012A3(): void {
  // a missing ledger (the project root is known) and a property with no input domain
  const { errors } = reportOf(spec({ inputs: 'none — bounds pending' }));
  const prop = errors.filter((f) => f.code.startsWith('prop_'));
  expect(prop.map((f) => f.code).sort()).toEqual(['prop_inputs_missing', 'prop_ledger_incomplete']);
  for (const f of prop) expect(f.hint, f.code).toMatch(/\S/);
  expect(prop.find((f) => f.code === 'prop_ledger_incomplete')!.hint).toContain('ledger');
  expect(prop.find((f) => f.code === 'prop_ledger_incomplete')!.hint).toContain('REQ-T-001');
  expect(propertyHint('prop_target_unresolved')).toContain('new:');
  // every property rule has its own hint, not the fallback
  const fallback = propertyHint('prop_not_a_rule');
  for (const rule of PROPERTY_RULES) {
    expect(propertyHint(rule), rule).toMatch(/\S/);
    expect(propertyHint(rule), rule).not.toBe(fallback);
  }
}

// ---------------------------------------------------------------- REQ-DEPTH-013

const TARGET = 'src/pay/transfer.ts:transfer';
type Ledger = { criteria: Record<string, string>; targets: Record<string, Record<string, string>>; signals: Record<string, string> };

function writeLedgerFor(source: string, extra: Record<string, string> = {}) {
  const root = project({ 'specs/t.md': source, ...extra });
  const out = runPropertiesCli(['ledger', 'REQ-T-001', '--write'], { projectRoot: root });
  const ledger = YAML.parse(fs.readFileSync(path.join(root, 'specs', 'ledgers', 'REQ-T-001.yaml'), 'utf-8')) as Ledger;
  return { root, out, ledger };
}

function reqDepth013A1(): void {
  const { out, ledger } = writeLedgerFor(spec());
  expect(ledger.criteria.A1).toBe('PROPERTY P1');
  expect(ledger.criteria.A2).toBe('');
  expect(ledger.targets[TARGET]!.total).toBe('APPLIES P1');
  expect(ledger.targets[TARGET]!.idempotence).toBe('');
  expect(out.output).toContain('filled from the spec');
  expect(out.output).toMatch(/\d+ row\(s\) still need a disposition/);
}

function reqDepth013A2(): void {
  const { ledger } = writeLedgerFor(spec({ body: ['examples only: R2 — one fixed code, pinned by A2', ''] }));
  expect(ledger.signals['spec:rule:REQ-T-001:R1']).toBe('COVERED BY P1');
  expect(ledger.signals['spec:rule:REQ-T-001:R2']).toBe('EXAMPLE — one fixed code, pinned by A2');
  expect(ledger.signals['spec:data:REQ-T-001:amount']).toBe('COVERED BY P1');
  const inA1 = Object.entries(ledger.signals).filter(([k]) => k.startsWith('spec:number:REQ-T-001.A1:'));
  expect(inA1.length).toBeGreaterThan(0);
  for (const [, v] of inA1) expect(v).toBe('COVERED BY P1');
  // a signal inside the uncovered criterion A2 is left for the model
  const inA2 = Object.entries(ledger.signals).filter(([k]) => k.includes(':REQ-T-001.A2:'));
  for (const [, v] of inA2) expect(v).toBe('');
}

function reqDepth013A3(): void {
  const existing = 'requirement: REQ-T-001\ncriteria:\n  A1: EXAMPLE — one fixed date\n';
  const { root, ledger } = writeLedgerFor(spec(), { 'specs/ledgers/REQ-T-001.yaml': existing });
  expect(ledger.criteria.A1).toBe('EXAMPLE — one fixed date');
  // every row the tool filled names a declared property and passes the ledger check
  const filled = [...Object.values(ledger.criteria), ...Object.values(ledger.targets[TARGET]!), ...Object.values(ledger.signals)].filter((v) => v !== '');
  for (const v of filled) expect(v).not.toMatch(/P[2-9]/);
  const check = JSON.parse(runPropertiesCli(['ledger', 'REQ-T-001', '--json'], { projectRoot: root }).output) as { invalid: Array<{ row: string; problem: string }> };
  expect(check.invalid.filter((i) => i.problem !== 'empty')).toEqual([]);
}

// ---------------------------------------------------------------- REQ-DEPTH-014

const TICKET = 'PAY-1 Transfers. The amount is at least 0.01 and at most 50,000 EUR; anything else gets AMOUNT_OUT_OF_RANGE.';

async function projectWithTicket(source: string, ticket: string | null) {
  const root = project({ 'specs/t.md': source });
  if (ticket !== null) await runStart({ projectRoot: root, arg: ticket });
  return root;
}

const WITH_BALANCE = () => spec({ property: null }).replace('- amount: decimal; 0.01..50000.00; 2 dp; EUR', '- amount: decimal; 0.01..50000.00; 2 dp; EUR\n- balance: integer; 0..999999\n- limit: decimal; -1e15..1e15');

async function reqDepth014A1(): Promise<void> {
  const root = await projectWithTicket(WITH_BALANCE(), TICKET + ' Limits run from -1e15 to 1e15.');
  const confirm = assessReadinessFromFile(root, 'REQ-T-001').confirm;
  // 0.01 and 50000.00 are in the ticket (50,000 by value); 2 (decimal places) and 999999 are not
  expect(confirm.map((c) => c.value)).toContain(999999);
  expect(confirm.find((c) => c.value === 999999)!.where).toContain('balance');
  expect(confirm.map((c) => c.value)).not.toContain(0.01);
  expect(confirm.map((c) => c.value)).not.toContain(50000);
  expect(confirm.map((c) => c.value)).not.toContain(0);
  expect(confirm.map((c) => c.value)).not.toContain(1e15); // exponent bounds compared as numbers
  expect(confirm.filter((c) => c.value === 999999)).toHaveLength(1);
  // exactly one entry when the spec adds only the balance range
  const only = spec({ property: null }).replace('- amount: decimal; 0.01..50000.00; 2 dp; EUR', '- amount: decimal; 0.01..50000.00; EUR\n- balance: integer; 0..999999');
  expect(assessReadinessFromFile(await projectWithTicket(only, TICKET), 'REQ-T-001').confirm).toEqual([{ value: 999999, where: 'data field `balance`' }]);
}

async function reqDepth014A2(): Promise<void> {
  const withTicket = formatEvidencePlan(assessReadinessFromFile(await projectWithTicket(WITH_BALANCE(), TICKET), 'REQ-T-001'));
  const lines = withTicket.split('\n');
  const at = lines.findIndex((l) => l.includes('not in the ticket'));
  expect(at).toBeGreaterThan(-1);
  expect(lines.filter((l) => l.includes('not in the ticket'))).toHaveLength(1);
  expect(lines.slice(at).join('\n')).toContain('999999');
  const noTicket = assessReadinessFromFile(await projectWithTicket(WITH_BALANCE(), null), 'REQ-T-001');
  expect(noTicket.confirm).toEqual([]);
  expect(formatEvidencePlan(noTicket)).not.toContain('not in the ticket');
}

async function reqDepth014A3(): Promise<void> {
  const root = await projectWithTicket(WITH_BALANCE(), TICKET);
  const result = assessReadinessFromFile(root, 'REQ-T-001');
  const confirm = formatConfirm(result.confirm);
  const readiness = () => ({ ready: true, findings: [], confirm, confirmCount: result.confirm.length });
  // what gemini-3.8-flash relied on: values it chose itself, approved unseen
  const refused = recordApproval({ projectRoot: root, spec: 'REQ-T-001', env: {}, readiness });
  expect(refused.ok).toBe(false);
  expect(refused.lines.join('\n')).toContain('999999');
  expect(refused.lines.join('\n')).toContain('not in the ticket');
  expect(refused.lines.join('\n')).toContain('--confirm-values');
  const ok = recordApproval({ projectRoot: root, spec: 'REQ-T-001', env: {}, confirmValues: true, readiness });
  expect(ok.ok).toBe(true);
  if (ok.ok) expect(ok.state.approvals.find((a) => a.stage === 1)!.confirmedValues).toBe(result.confirm.length);
  // nothing to confirm: no flag needed
  const clean = await projectWithTicket(WITH_BALANCE(), TICKET);
  expect(recordApproval({ projectRoot: clean, spec: 'REQ-T-001', env: {}, readiness: () => ({ ready: true, findings: [], confirm: [], confirmCount: 0 }) }).ok).toBe(true);
  // a requirement that is not ready is refused either way
  const other = await projectWithTicket(WITH_BALANCE(), TICKET);
  for (const confirmValues of [true, false]) {
    const no = recordApproval({ projectRoot: other, spec: 'REQ-T-001', env: {}, confirmValues, readiness: () => ({ ready: false, findings: ['lint error'], confirm, confirmCount: 1 }) });
    expect(no.ok).toBe(false);
  }
}

async function reqDepth014A4(): Promise<void> {
  const rules = [
    'R1: The amount is from 0.01 to 50000.00 EUR.',
    'R2: An amount outside that range is refused with the code `AMOUNT_OUT_OF_RANGE`.',
    'R3: A 6th transfer in one day is refused with the code `LIMIT_REACHED`.',
    'R4: When more than one rule is broken, any of the codes may be returned.',
  ];
  const source = spec({ property: null, rules });
  const list = assessReadinessFromFile(await projectWithTicket(source, TICKET), 'REQ-T-001').confirm;
  expect(list.filter((c) => c.value === 'LIMIT_REACHED')).toEqual([{ value: 'LIMIT_REACHED', where: 'rule R3' }]);
  expect(list.filter((c) => c.value === 'AMOUNT_OUT_OF_RANGE')).toEqual([]);
  const order = list.filter((c) => typeof c.value === 'string' && c.value.startsWith('which error'));
  expect(order).toEqual([{ value: 'which error is returned when several rules are broken', where: 'rule R4' }]);
  // when the ticket itself states the order, the rule is not a value to confirm
  const stated = assessReadinessFromFile(await projectWithTicket(source, TICKET + ' The rules are checked in this order: range, then limit.'), 'REQ-T-001').confirm;
  expect(stated.filter((c) => typeof c.value === 'string' && c.value.startsWith('which error'))).toEqual([]);
}

function reqDepth010A3(): void {
  // What Gemini Helium wrote on 2026-12-30 to get past the gate: an open point in other words.
  const dodge = spec({ rules: TWO_CODES }).replace('- A transfer of 0.00 is refused with `AMOUNT_OUT_OF_RANGE` (rules: R2)', '- A transfer of 0.00 returns one code (precedence order pending user confirmation) (rules: R2)');
  expect(of(dodge, 'depth_open_marker')).toHaveLength(1);
  // the hint asks; it does not offer an answer to pick
  const hint = of(spec({ rules: TWO_CODES }), 'depth_precedence_unstated')[0]!.hint!;
  expect(hint).toContain('ask the developer');
  expect(hint).not.toMatch(/any one of the codes may be returned/);
}

// ---------------------------------------------------------------- REQ-DEPTH-015

function reqDepth015A1(): void {
  const source = spec().replace('  kind: total', '  kind: conservation');
  const slice = requirementSlice(new MarkdownSpecExtractor('specs/t.md', source).extract(), source, 'REQ-T-001')!;
  const signal = (src: string, suggests: string[], location = TARGET) =>
    ({ id: 'S', key: `${src}:${location}:x`, source: src, location, text: 'x', suggests }) as never;
  const derived = derivedDispositions(slice, [
    signal('signature', []),
    signal('money', ['conservation', 'model']),
    signal('security', ['authorization']),
    signal('money', ['conservation', 'model'], 'src/other.ts:other'),
  ]);
  expect(derived[`signals/signature:${TARGET}:x`]).toBe('COVERED BY P1');
  expect(derived[`signals/money:${TARGET}:x`]).toBe('COVERED BY P1');
  expect(derived[`signals/security:${TARGET}:x`]).toBeUndefined();
  expect(derived['signals/money:src/other.ts:other:x']).toBeUndefined();
}

function reqDepth015A2(): void {
  // the property's inputs state no domain: a lint error whose finding carries a hint
  const root = project({ 'specs/t.md': spec({ inputs: 'none — bounds pending', property: 'covers: A1' }) });
  const result = assessReadinessFromFile(root, 'REQ-T-001');
  expect(result.ready).toBe(false);
  const reason = result.reasons.find((r) => r.includes('prop_inputs_missing'))!;
  expect(reason).toContain('Fix:');
  expect(reason).toContain('## Data');
  expect(formatEvidencePlan(result).split('\n')[0]).toBe('READY=no REQ-T-001');
}

function reqDepth015A3(): void {
  const wf = YAML.parse(fs.readFileSync(path.join(__dirname, '..', 'src', 'workflows', 'defaults', 'specship-build.yaml'), 'utf-8')) as {
    nodes: Array<{ id: string; run?: string; fix?: string; fix_tools?: string[] }>;
  };
  const check = (gate: { run?: string; fix?: string; fix_tools?: string[] }) => {
    const lines = (gate.run ?? '').split('\n');
    const ledger = lines.findIndex((l) => l.includes('properties ledger $INPUT.SPEC_ID --write'));
    const ready = lines.findIndex((l) => /\bready \$INPUT\.SPEC_ID/.test(l));
    expect(ledger).toBeGreaterThan(-1);
    expect(ledger).toBeLessThan(ready);
    expect(gate.fix_tools).toEqual(expect.arrayContaining(['specship_cli_run', 'specship_lint']));
    expect(gate.fix).toContain('specs/ledgers');
  };
  const gate = wf.nodes.find((n) => n.id === 'static_gate')!;
  check(gate);
  expect(() => check({ ...gate, run: (gate.run ?? '').split('\n').filter((l) => !l.includes('properties ledger')).join('\n') })).toThrow();
}

function reqDepth015A4(): void {
  const wf = YAML.parse(fs.readFileSync(path.join(__dirname, '..', 'src', 'workflows', 'defaults', 'specship-build.yaml'), 'utf-8')) as {
    nodes: Array<{ id: string; run?: string; prompt?: string }>;
  };
  expect(wf.nodes.find((n) => n.id === 'static_gate')!.run).toContain('postcheck $INPUT.SPEC_ID');
  const prompt = wf.nodes.find((n) => n.id === 'tests_first')!.prompt!;
  expect(prompt).toContain('NAMED function');
  expect(prompt).toMatch(/it\('REQ-X\.A3[^']*', refusesBelowTheMinimum\)/);
  // what the real build wrote: a bullet naming an id, not a function
  const source = spec({ body: ['verifies:', '  - __tests__/t.test.ts:REQ-T-001.A1', ''] });
  const root = project({ 'specs/t.md': source, '__tests__/t.test.ts': "it('REQ-T-001.A1 REQ-T-001.A2 REQ-T-001.E1 REQ-T-001.E2: x', () => {});\n" });
  const findings = checkVerifiesCoverage(root, source, 'REQ-T-001');
  expect(findings.some((f) => f.message.includes('no symbol REQ-T-001.A1 defined'))).toBe(true);
}

// ---------------------------------------------------------------- REQ-DEPTH-016

interface Loyalty { rules: string[]; criteria: string[]; properties?: string[]; body?: string[] }

/** A loyalty requirement, REQ-L-001, built from rules and criteria. */
function loyalty(o: Loyalty): string {
  return [
    '---', 'id: L-DOC', 'depth: full', '---', '', '<!-- id: L-DOC -->', '# Loyalty', '', 'Non-goals: earning points. Test plan: one test per criterion.', '',
    '<!-- id: REQ-L-001 -->', '## A customer MUST be able to redeem points', '',
    '## Intent', '- actor: a customer', '- trigger: checkout', '- outcome: points become a discount', '- out of scope: earning points', '',
    '## Rules', ...o.rules.map((r, i) => `- R${i + 1}: ${r}`), '',
    '## Data', '- points: integer; 500..20000', '',
    '## Examples', '- E1 (R1): given 2000 points; when 500 are redeemed; then 1500 are left', '- E2 (R1): given 30000 points; when 20000 are redeemed; then 20001 would be refused with `POINTS_ABOVE_MAXIMUM`', '',
    ...(o.body ?? []),
    ...(o.properties ? [] : ['properties: none — fixture', '']),
    '## Acceptance', ...o.criteria.flatMap((c, i) => [`<!-- id: REQ-L-001.A${i + 1} -->`, `- ${c}`]), '',
    ...(o.properties ? ['## Properties', ...o.properties, ''] : []),
  ].join('\n');
}
const lcodes = (source: string, code: string) => lintSpecSource('specs/l.md', source).filter((f) => f.code === code);

const LIMITS = 'Points are at least 500 and at most 20000.';
const LIST = 'A refusal changes nothing and returns one of `POINTS_BELOW_MINIMUM`, `POINTS_ABOVE_MAXIMUM`.';
const BELOW = 'Fewer than 500 points is refused with `POINTS_BELOW_MINIMUM`.';
const ABOVE = 'More than 20000 points is refused with `POINTS_ABOVE_MAXIMUM`.';
const ORDER = 'When more than one rule is broken, the first failing check in the order R3, R4 gives the code.';
const PER_CODE = [LIMITS, LIST, BELOW, ABOVE, ORDER];
const SPLIT_CRITERIA = ['500 and 20000 points are accepted (rules: R1)', '400 points is refused with `POINTS_BELOW_MINIMUM` (rules: R2, R3)', '20100 points is refused with `POINTS_ABOVE_MAXIMUM` (rules: R4)', 'A request breaking both limits of 500 and 20000 is refused with `POINTS_BELOW_MINIMUM` (rules: R5)'];

function reqDepth016A1(): void {
  // what Gemini wrote: one rule with the limits, one rule listing the codes
  const bundled = lcodes(loyalty({ rules: [LIMITS, LIST, ORDER], criteria: ['500 and 20000 points are accepted; 400 is refused (rules: R1, R2, R3)'] }), 'depth_code_unmapped');
  expect(bundled.map((f) => f.message.match(/`([A-Z_]+)`/)![1]).sort()).toEqual(['POINTS_ABOVE_MAXIMUM', 'POINTS_BELOW_MINIMUM']);
  for (const f of bundled) expect(f.hint).toMatch(/rule of its own/);
  // one rule per code clears it; the list rule may stay
  expect(lcodes(loyalty({ rules: PER_CODE, criteria: SPLIT_CRITERIA }), 'depth_code_unmapped')).toHaveLength(0);
}

function reqDepth016A2(): void {
  const both = '400 points is refused with `POINTS_BELOW_MINIMUM`; 20100 points with `POINTS_ABOVE_MAXIMUM`';
  const bundled = lcodes(loyalty({ rules: PER_CODE, criteria: [SPLIT_CRITERIA[0]!, `${both} (rules: R2, R3, R4)`, SPLIT_CRITERIA[3]!] }), 'depth_criterion_bundled');
  expect(bundled.map((f) => f.specId)).toEqual(['REQ-L-001.A2']);
  expect(bundled[0]!.hint).toContain('one criterion per refusal code');
  // a criterion about which code wins may name both
  expect(lcodes(loyalty({ rules: PER_CODE, criteria: [...SPLIT_CRITERIA.slice(0, 3), `${both} when both limits are broken at once, 500 and 20000 (rules: R5)`] }), 'depth_criterion_bundled')).toHaveLength(0);
  // one refusal code: nothing to map, nothing to split
  const one = loyalty({ rules: [LIMITS, BELOW], criteria: ['500 and 20000 points are accepted (rules: R1)', '400 points is refused with `POINTS_BELOW_MINIMUM` (rules: R2)'] });
  expect([...lcodes(one, 'depth_code_unmapped'), ...lcodes(one, 'depth_criterion_bundled')]).toEqual([]);
}

function reqDepth016A3(): void {
  const prop = (n: number, statement: string, oracle: string, covers: string) => [
    `<!-- id: REQ-L-001.P${n} -->`, `- ${statement}`, '  kind: total', '  target: new:src/l.ts:redeem', '  inputs: points 0..30000', `  oracle: ${oracle}`, `  covers: ${covers}`,
  ];
  const base = { rules: PER_CODE, criteria: SPLIT_CRITERIA, body: ['examples only: R5 — one fixed order of two checks, pinned by A4', ''] };
  const anyOf = prop(1, 'For every refused request, the code is one of the refusal codes and the points 500 and 20000 bound the range.', 'code in {POINTS_BELOW_MINIMUM, POINTS_ABOVE_MAXIMUM}', 'A1, A2, A3');
  const unreached = (properties: string[]) => lcodes(loyalty({ ...base, properties }), 'depth_rule_no_property').map((f) => f.message.match(/rule (R\d+)/)![1]);
  // "is one of" names both codes and proves neither per-code rule (R3, R4)
  expect(unreached(anyOf)).toEqual(['R3', 'R4']);
  const below = prop(2, 'For every request below 500 points, the request is refused with POINTS_BELOW_MINIMUM.', "code == 'POINTS_BELOW_MINIMUM'", 'A2');
  expect(unreached([...anyOf, ...below])).toEqual(['R4']);
}

function reqDepth016A4(): void {
  const withLine = (line: string) => loyalty({ rules: [LIMITS, BELOW, 'A refusal changes nothing.'], criteria: ['500 and 20000 points are accepted (rules: R1)', '400 points is refused with `POINTS_BELOW_MINIMUM` (rules: R2, R3)'], body: [line, ''], properties: [
    '<!-- id: REQ-L-001.P1 -->', '- For every request from 500 to 20000 points, the request is accepted.', '  kind: total', '  target: new:src/l.ts:redeem', '  inputs: points 500..20000', '  oracle: result.accepted', '  covers: A1',
  ] });
  const limit = lcodes(withLine('examples only: R2 — the limit is checked by A2'), 'depth_examples_only_invalid');
  expect(limit).toHaveLength(1);
  expect(limit[0]!.message).toContain('R2');
  expect(limit[0]!.message).toContain('500');
  // a limit on that line exempts nothing: R2 still needs a property
  expect(lcodes(withLine('examples only: R2 — the limit is checked by A2'), 'depth_rule_no_property').map((f) => f.message.match(/rule (R\d+)/)![1])).toContain('R2');
  // a rule with no number may be examples-only
  expect(lcodes(withLine('examples only: R3 — one fixed statement, pinned by A2'), 'depth_examples_only_invalid')).toHaveLength(0);
}

describe('every rule reaches a property or a written reason (REQ-DEPTH-008)', () => {
  it('REQ-DEPTH-008.A1 REQ-DEPTH-008.E1 REQ-DEPTH-008.E3: a rule no property reaches is an error', reqDepth008A1);
  it('REQ-DEPTH-008.A2 REQ-DEPTH-008.E2: the examples-only line needs a real reason and real rules', reqDepth008A2);
  it('REQ-DEPTH-008.A3 REQ-DEPTH-008.E4: a ledger reason must be specific under depth: full', reqDepth008A3);
  it('REQ-DEPTH-008.A4 REQ-DEPTH-008.E6: a broad property does not reach rules it never speaks about', reqDepth008A4);
  it('REQ-DEPTH-008.A5 REQ-DEPTH-008.E5: a property input that names no data field is flagged', reqDepth008A5);
});

describe("postcheck finds each example's codes in the tests (REQ-DEPTH-009)", () => {
  it('REQ-DEPTH-009.A1 REQ-DEPTH-009.E1 REQ-DEPTH-009.E2: a code the tests lack is reported', reqDepth009A1);
  it('REQ-DEPTH-009.A2 REQ-DEPTH-009.E3: no examples or no depth declaration, no finding', reqDepth009A2);
});

describe('several refusal codes need an order (REQ-DEPTH-010)', () => {
  it('REQ-DEPTH-010.A1 REQ-DEPTH-010.E1 REQ-DEPTH-010.E2: two codes and no order is an error with a question', reqDepth010A1);
  it('REQ-DEPTH-010.A2 REQ-DEPTH-010.E3: one code, or states that are not refusals, need none', reqDepth010A2);
  it('REQ-DEPTH-010.A3: the hint asks and offers no answer; "pending user confirmation" is an open marker', reqDepth010A3);
});

describe('a project may require depth: full (REQ-DEPTH-011)', () => {
  it('REQ-DEPTH-011.A1 REQ-DEPTH-011.E1: with the key set, an undeclared spec is an error', reqDepth011A1);
  it('REQ-DEPTH-011.A2 REQ-DEPTH-011.E2: any other value leaves it a warning', reqDepth011A2);
});

describe('the lint report says what to do next (REQ-DEPTH-012)', () => {
  it('REQ-DEPTH-012.A1 REQ-DEPTH-012.E1: errors to fix now and errors for the developer are counted, and the report ends with Next:', reqDepth012A1);
  it('REQ-DEPTH-012.A2 REQ-DEPTH-012.E2 REQ-DEPTH-012.E3: only questions left means not ready; no errors means no next entry', reqDepth012A2);
  it('REQ-DEPTH-012.A3 REQ-DEPTH-012.E4: every property finding carries its fix', reqDepth012A3);
});

describe('writing the ledger fills the rows the spec already answers (REQ-DEPTH-013)', () => {
  it('REQ-DEPTH-013.A1 REQ-DEPTH-013.E1: covered criteria and the property\'s own kind are filled', reqDepth013A1);
  it('REQ-DEPTH-013.A2 REQ-DEPTH-013.E2: rule, data and number rows follow from the spec', reqDepth013A2);
  it('REQ-DEPTH-013.A3 REQ-DEPTH-013.E3: a filled row is never changed and every filled row is valid', reqDepth013A3);
});

describe('the plan lists the values the ticket does not state (REQ-DEPTH-014)', () => {
  it('REQ-DEPTH-014.A1 REQ-DEPTH-014.E1: a number in the rules or data that the ticket lacks is listed once', reqDepth014A1);
  it('REQ-DEPTH-014.A2 REQ-DEPTH-014.E2: the plan prints the list; no ticket, no list', reqDepth014A2);
  it('REQ-DEPTH-014.A3 REQ-DEPTH-014.E3: approval is refused until the values are confirmed', reqDepth014A3);
  it('REQ-DEPTH-014.A4 REQ-DEPTH-014.E4: an unlisted code and an invented order of checks are listed too', reqDepth014A4);
});

describe('the static gate keeps the ledger current after the code is written (REQ-DEPTH-015)', () => {
  it('REQ-DEPTH-015.A1 REQ-DEPTH-015.E1: a code signal is covered by a property of a suggested kind on the same symbol', reqDepth015A1);
  it('REQ-DEPTH-015.A2 REQ-DEPTH-015.E2: a readiness reason carries the fix', reqDepth015A2);
  it('REQ-DEPTH-015.A3 REQ-DEPTH-015.E3: the gate writes the ledger before it checks, and its fix step has the tools', reqDepth015A3);
  it('REQ-DEPTH-015.A4 REQ-DEPTH-015.E4: the gate runs postcheck and tests are named functions', reqDepth015A4);
});

describe('a rule, a criterion and a property each state one thing (REQ-DEPTH-016)', () => {
  it('REQ-DEPTH-016.A1 REQ-DEPTH-016.E1: every refusal code needs a rule of its own', reqDepth016A1);
  it('REQ-DEPTH-016.A2 REQ-DEPTH-016.E2: a criterion checks one refusal, unless it is about which one wins', reqDepth016A2);
  it('REQ-DEPTH-016.A3 REQ-DEPTH-016.E3: a property naming several codes proves none of them', reqDepth016A3);
  it('REQ-DEPTH-016.A4 REQ-DEPTH-016.E4: a rule that states a limit cannot be examples-only', reqDepth016A4);
});
