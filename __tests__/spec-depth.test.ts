/**
 * The depth contract (DEPTH-DOC, REQ-DEPTH-001..006): intent, rules, data and
 * examples per requirement, traced to the criteria, with fix-it findings, a
 * score, harvest signals and test cases.
 */
import { describe, it, expect, afterEach } from 'vitest';
import fc from 'fast-check';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as YAML from 'yaml';
import { MarkdownSpecExtractor } from '../src/extraction/specs/markdown-spec-extractor';
import { citedRules, depthDeclaration, parseDepthSections, requirementDepth } from '../src/spec-depth/parse';
import { depthScore, lintDepth } from '../src/spec-depth/lint';
import { deriveCases } from '../src/spec-depth/cases';
import { formatLintReport, lintSpecSource, lintSpecs } from '../src/spec-lint/lint';
import { harvestSignals, requirementSlice } from '../src/properties/harvest';
import { runPropertiesCli } from '../src/properties/cli';
import { assessReadinessFromFile, formatEvidencePlan } from '../src/spec-quality/readiness';
import { checkExampleCoverage } from '../src/spec-quality/postcheck';

const tmpDirs: string[] = [];
afterEach(() => {
  for (const d of tmpDirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});
function project(files: Record<string, string>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'spec-depth-'));
  tmpDirs.push(dir);
  for (const [rel, body] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), body);
  }
  return dir;
}

/** The complete spec the skill ships as its worked example. */
export function shippedExample(): string {
  const md = fs.readFileSync(path.join(__dirname, '..', 'skills', 'spec-author', 'references', 'example.md'), 'utf-8');
  const m = md.match(/```markdown\n([\s\S]*?)\n```/);
  if (!m) throw new Error('example.md has no fenced spec');
  return m[1]!;
}

interface Parts {
  depth?: string | null;
  intent?: string[];
  rules?: string[];
  data?: string[];
  examples?: string[];
  criteria?: string[];
  extra?: string;
  id?: string;
}

const FULL: Required<Omit<Parts, 'depth' | 'extra' | 'id'>> = {
  intent: ['actor: a customer', 'trigger: the customer confirms a transfer', 'outcome: the money has moved once', 'out of scope: scheduled transfers'],
  rules: ['R1: The amount is from 0.01 to 50000.00 EUR.', 'R2: A refused transfer changes no balance and returns `AMOUNT_OUT_OF_RANGE`.'],
  data: ['amount: decimal; 0.01..50000.00; 2 dp; EUR'],
  examples: [
    'E1 (R1): given a source of 100.00; when the customer transfers 0.01; then the source is 99.99',
    'E2 (R1, R2): given a source of 60000.00; when the customer transfers 50000.01; then it is refused with `AMOUNT_OUT_OF_RANGE`',
  ],
  criteria: [
    'A transfer of 0.01 and a transfer of 50000.00 each succeed (rules: R1)',
    'A transfer of 0.00 is refused with `AMOUNT_OUT_OF_RANGE` and the balance stays 100.00 (rules: R1, R2)',
  ],
};

/** One requirement (default REQ-T-001); any part can be replaced or dropped with []. */
function requirement(p: Parts = {}): string {
  const id = p.id ?? 'REQ-T-001';
  const part = <K extends keyof typeof FULL>(k: K) => p[k] ?? FULL[k];
  const section = (title: string, bullets: string[]) => (bullets.length ? [`## ${title}`, ...bullets.map((b) => `- ${b}`), ''] : []);
  return [
    `<!-- id: ${id} -->`,
    '## A customer MUST be able to transfer money',
    '',
    'A customer moves an amount between two accounts.',
    '',
    ...section('Intent', part('intent')),
    ...section('Rules', part('rules')),
    ...section('Data', part('data')),
    ...section('Examples', part('examples')),
    p.extra ?? '',
    'properties: none — fixture',
    '',
    '## Acceptance',
    ...part('criteria').flatMap((c, i) => [`<!-- id: ${id}.A${i + 1} -->`, `- ${c}`]),
    '',
  ].join('\n');
}

function spec(body: string | Parts = {}, depth: string | null = 'full'): string {
  const front = ['---', 'id: T-DOC', 'title: Transfers', ...(depth === null ? [] : [`depth: ${depth}`]), '---', ''];
  return [...front, '<!-- id: T-DOC -->', '# Transfers', '', 'Non-goals: scheduled transfers. Test plan: one test per criterion.', '', typeof body === 'string' ? body : requirement(body)].join('\n');
}

/** A pilot-style requirement: prose and example-shaped criteria, no depth section. */
const THIN = { intent: [], rules: [], data: [], examples: [], criteria: ['10% off 1000 is 900.', 'A percent of 101 throws a `RangeError`.'] };

function lint(source: string) {
  return lintSpecSource('specs/t.md', source);
}
function codes(source: string): string[] {
  return lint(source).map((f) => f.code);
}
function depthCodes(source: string): string[] {
  return codes(source).filter((c) => c.startsWith('depth_') || c === 'spec_depth_undeclared');
}
function extract(source: string) {
  return new MarkdownSpecExtractor('specs/t.md', source).extract();
}

// ---------------------------------------------------------------- REQ-DEPTH-001

function reqDepth001A1(): void {
  const withSections = extract(spec());
  const without = extract(spec(THIN));
  expect(withSections.errors.filter((e) => e.code === 'spec_missing_id')).toHaveLength(0);
  expect(withSections.specs.map((s) => `${s.kind}:${s.id}`)).toEqual(without.specs.map((s) => `${s.kind}:${s.id}`));
  // any letter case
  expect(extract(spec().replace('## Rules', '## RULES')).errors.filter((e) => e.code === 'spec_missing_id')).toHaveLength(0);
}

function reqDepth001A2(): void {
  const errors = extract(spec({ extra: '## Notes\nfree text\n' })).errors.filter((e) => e.code === 'spec_missing_id');
  expect(errors).toHaveLength(1);
  expect(errors[0]!.message).toContain('Notes');
}

function reqDepth001A3(): void {
  const source = spec({ rules: ['R1: The fee is 2.50 EUR.', 'not a rule'], data: ['amount: decimal; 0.01..50000.00; 2 dp', 'currency: enum; EUR | USD'] });
  const d = requirementDepth(extract(source), source, 'REQ-T-001')!;
  expect([...d.intent.keys()]).toEqual(['actor', 'trigger', 'outcome', 'out of scope']);
  expect(d.rules).toEqual([expect.objectContaining({ id: 'R1', text: 'The fee is 2.50 EUR.' })]);
  expect(d.fields.map((f) => [f.name, f.type, f.domain])).toEqual([
    ['amount', 'decimal', '0.01..50000.00; 2 dp'],
    ['currency', 'enum', 'EUR | USD'],
  ]);
  const e2 = d.examples[1]!;
  expect([e2.id, e2.rules, e2.malformed]).toEqual(['E2', ['R1', 'R2'], false]);
  expect(e2.given).toContain('60000.00');
  expect(e2.when).toContain('50000.01');
  expect(e2.then).toContain('AMOUNT_OUT_OF_RANGE');
  // the bullet that fits no shape comes back with its file line
  const bad = d.malformed.find((m) => m.text === 'not a rule')!;
  expect(bad.section).toBe('rules');
  expect(source.split('\n')[bad.line - 1]).toBe('- not a rule');
}

function reqDepth001A4(): void {
  expect(citedRules('The fee is 2.50 (rules: R1, R3)')).toEqual(['R1', 'R3']);
  expect(citedRules('The fee is 2.50')).toEqual([]);
  // a tag quoted in backticks is prose, not the criterion's own tag
  expect(citedRules('A criterion ending `(rules: R9)` cites it (rules: R2)')).toEqual(['R2']);
  const d = parseDepthSections(['## Data', '- none — no inputs']);
  expect(d.dataWaiver).toBe('no inputs');
  expect(d.fields).toHaveLength(0);
}

// ---------------------------------------------------------------- REQ-DEPTH-002

function reqDepth002A1(): void {
  const findings = lint(spec({ intent: ['actor: a customer'] })).filter((f) => f.code === 'depth_intent_missing');
  expect(findings).toHaveLength(1);
  for (const key of ['trigger', 'outcome', 'out of scope']) expect(findings[0]!.message).toContain(key);
  expect(findings[0]!.message).not.toContain('actor,');
}

function reqDepth002A2(): void {
  const thin = lint(spec({ rules: [], data: [], examples: [FULL.examples[0]!], criteria: ['A transfer of 0.01 succeeds; 0.00 is refused.'] }));
  for (const code of ['depth_rules_missing', 'depth_data_missing', 'depth_examples_missing']) {
    const f = thin.find((x) => x.code === code);
    expect(f, code).toBeDefined();
    expect(f!.specId).toBe('REQ-T-001');
    expect(f!.severity).toBe('error');
  }
  expect(codes(spec({ data: ['none — the clock is the only input'] }))).not.toContain('depth_data_missing');
  // a waiver whose reason is itself an open question waives nothing (found with Gemini)
  expect(codes(spec({ data: ['none — bounds are not specified'] })).filter((c) => c === 'depth_data_missing')).toHaveLength(1);
}

function reqDepth002A3(): void {
  const unbounded = (bullet: string) => lint(spec({ data: [FULL.data[0]!, bullet] })).filter((f) => f.code === 'depth_data_unbounded');
  expect(unbounded('fee: decimal')).toHaveLength(1);
  expect(unbounded('fee: decimal')[0]!.message).toContain('`fee`');
  expect(unbounded('fee: decimal')[0]!.hint).toContain('never invent a maximum');
  // `min 0` states a lower limit with no invented maximum
  for (const ok of ['currency: enum; EUR | USD', 'note: string; length 0..140', 'active: boolean', 'balance: integer; min 0; points']) {
    expect(unbounded(ok), ok).toHaveLength(0);
  }
  expect(lint(spec()).filter((f) => f.code === 'depth_data_unbounded')).toHaveLength(0); // amount: decimal; 0.01..50000.00
}

function reqDepth002A4(): void {
  const undeclared = lint(spec(THIN, null));
  expect(undeclared.filter((f) => f.code === 'spec_depth_undeclared' && f.severity === 'warning')).toHaveLength(1);
  expect(undeclared.filter((f) => f.code.startsWith('depth_'))).toHaveLength(0);
  expect(depthCodes(spec(THIN, 'legacy — written before DEPTH-DOC'))).toEqual([]);
  expect(depthCodes(spec(THIN, 'legacy'))).toEqual(['depth_declaration_invalid']);
  expect(depthCodes(spec(THIN, 'deep'))).toEqual(['depth_declaration_invalid']);
  expect(depthDeclaration(spec(THIN, 'full')).kind).toBe('full');
}

// ---------------------------------------------------------------- REQ-DEPTH-003

function reqDepth003A1(): void {
  const one = [FULL.criteria[0]!.replace('(rules: R1)', '(rules: R1)'), 'A transfer of 0.00 is refused with `AMOUNT_OUT_OF_RANGE`'];
  const f = lint(spec({ criteria: one }));
  expect(f.filter((x) => x.code === 'depth_rule_uncovered').map((x) => x.message)).toEqual([expect.stringContaining('rule R2')]);
  expect(f.filter((x) => x.code === 'depth_criterion_unanchored').map((x) => x.specId)).toEqual(['REQ-T-001.A2']);
  const unknown = lint(spec({ criteria: [FULL.criteria[0]!, 'A transfer of 0.00 is refused with `AMOUNT_OUT_OF_RANGE` (rules: R9)'] }));
  expect(unknown.filter((x) => x.code === 'depth_unknown_rule').map((x) => x.specId)).toEqual(['REQ-T-001.A2']);
}

function reqDepth003A2(): void {
  const bad = lint(spec({ examples: ['E1: a transfer of 10 works', FULL.examples[1]!] })).filter((f) => f.code === 'depth_example_malformed');
  expect(bad).toHaveLength(1);
  const good = spec({ examples: ['E1 (R1): given a balance of 10; when 10 is sent; then the balance is 0', FULL.examples[1]!] });
  expect(codes(good)).not.toContain('depth_example_malformed');
}

function reqDepth003A3(): void {
  const vague = lint(spec({ rules: [...FULL.rules, 'R3: Errors are handled gracefully.'], criteria: [...FULL.criteria, 'A refusal shows the code `X1` (rules: R3)'] }));
  const f = vague.filter((x) => x.code === 'depth_vague_wording');
  expect(f).toHaveLength(1);
  expect(f[0]!.message).toContain('"gracefully"');
  const quoted = spec({ rules: [...FULL.rules, 'R3: The word `gracefully` is refused.'], criteria: [...FULL.criteria, 'A refusal shows the code `X1` (rules: R3)'] });
  expect(codes(quoted)).not.toContain('depth_vague_wording');
}

function reqDepth003A4(): void {
  const withBoth = spec({ criteria: ['A transfer of 0.01 and one of 50,000 each succeed (rules: R1)', FULL.criteria[1]!], examples: [FULL.examples[0]!, 'E2 (R2): given a source of 9.00; when the customer transfers 9.50; then it is refused with `AMOUNT_OUT_OF_RANGE`'] });
  expect(codes(withBoth)).not.toContain('depth_boundary_uncovered');
  const withoutMax = lint(withBoth.replace(' and one of 50,000 each succeed', ' succeeds')).filter((f) => f.code === 'depth_boundary_uncovered');
  expect(withoutMax).toHaveLength(1);
  expect(withoutMax[0]!.message).toContain('50000.00');
  // exponent bounds are numbers, compared by value
  const wide = spec({
    data: ['limit: decimal; -1e15..1e15'],
    criteria: ['A limit of -1000000000000000 and one of 1000000000000000 are accepted (rules: R1)', 'A limit of `abc` is refused with `AMOUNT_OUT_OF_RANGE` (rules: R2)'],
  });
  expect(codes(wide)).not.toContain('depth_boundary_uncovered');
}

function reqDepth003A5(): void {
  const successOnly = {
    rules: ['R1: The amount is from 0.01 to 50000.00 EUR.'],
    examples: ['E1 (R1): given a source of 100.00; when the customer transfers 0.01; then the source is 99.99', 'E2 (R1): given a source of 50000.00; when the customer transfers 50000.00; then the source is 0.00'],
    criteria: ['A transfer of 0.01 succeeds (rules: R1)'],
  };
  expect(codes(spec(successOnly))).toContain('depth_no_failure_case');
  const withRefusal = spec({ ...successOnly, criteria: [...successOnly.criteria, 'A value of 0 is rejected (rules: R1)'] });
  expect(codes(withRefusal)).not.toContain('depth_no_failure_case');
  const noValue = lint(spec({ criteria: [...FULL.criteria, 'The total is updated (rules: R1)'] })).filter((f) => f.code === 'depth_criterion_no_value');
  expect(noValue.map((f) => [f.specId, f.severity])).toEqual([['REQ-T-001.A3', 'error']]);
  expect(noValue[0]!.question).toMatch(/\S/);
  const emptyExample = lint(spec({ examples: [...FULL.examples, 'E3 (R1): given a customer; when they redeem points; then a discount is applied'] })).filter((f) => f.code === 'depth_example_no_value');
  expect(emptyExample).toHaveLength(1);
  expect(emptyExample[0]!.question).toMatch(/\S/);
}

function reqDepth003A6(): void {
  const open = (parts: Parts) => lint(spec(parts)).filter((f) => f.code === 'depth_open_marker');
  const rule = open({ rules: [FULL.rules[0]! + ' [needs review]', FULL.rules[1]!] });
  expect(rule).toHaveLength(1);
  expect(rule[0]!.severity).toBe('error');
  expect(rule[0]!.question).toMatch(/\S/);
  expect(open({ data: ['amount: decimal; 0.01..50000.00; TBC'] })).toHaveLength(1);
  expect(open({ examples: [FULL.examples[0]!, FULL.examples[1]! + ' QUESTION: which code?'] })).toHaveLength(1);
  expect(open({ rules: [FULL.rules[0]! + ' The marker `[needs review]` is refused.', FULL.rules[1]!] })).toHaveLength(0);
  // an unfilled slot is an open point too, in a rule and in a criterion
  expect(open({ rules: ['R1: The amount is from <OPEN: minimum points> to 50000.00 EUR.', FULL.rules[1]!] })).toHaveLength(1);
  const slot = open({ criteria: [FULL.criteria[0]!, 'A transfer of <lowest> is refused with `AMOUNT_OUT_OF_RANGE` and 0.00 moves (rules: R1, R2)'] });
  expect(slot.map((f) => f.specId)).toEqual(['REQ-T-001.A2']);
  expect(open({})).toHaveLength(0);
  // "no upper limit stated", beside a lower limit, is the honest answer (what Gemini Helium wrote on 2026-12-30)
  for (const honest of [
    'balance: integer; >= 0; points (upper bound unspecified by ticket)',
    'orderSubtotalEur: number; >= 10.00; EUR (lower bound from R3; upper bound unspecified by ticket)',
    'requestId: string; non-empty opaque request identifier (format and max length unspecified by ticket)',
    'balance: integer; min 0; points; no maximum is specified',
  ]) {
    expect(open({ data: [FULL.data[0]!, honest] }), honest).toHaveLength(0);
  }
  expect(open({ data: [FULL.data[0]!, 'balance: integer; unspecified'] })).toHaveLength(1);
  // open wording is an open point too: this is what Gemini wrote for a one-line ticket
  const worded = open({ rules: ['R1: Open question — the conversion rate and the limits are not specified in the ticket.', FULL.rules[1]!] });
  expect(worded).toHaveLength(1);
  expect(open({ rules: ['R1: The limit is to be confirmed.', FULL.rules[1]!] })).toHaveLength(1);
}

// ---------------------------------------------------------------- REQ-DEPTH-004

function reqDepth004A1(): void {
  const findings = lint(spec(THIN)).filter((f) => f.code.startsWith('depth_'));
  expect(findings.length).toBeGreaterThan(3);
  for (const f of findings) expect(f.hint, f.code).toMatch(/\S/);
  const data = findings.find((f) => f.code === 'depth_data_missing')!;
  expect(data.hint).toContain('## Data');
  expect(data.question).toContain('smallest and largest');
  for (const code of ['depth_intent_missing', 'depth_rules_missing', 'depth_examples_missing']) {
    expect(findings.find((f) => f.code === code)!.question, code).toMatch(/\S/);
  }
  const unbounded = lint(spec({ data: [FULL.data[0]!, 'fee: decimal'] })).find((f) => f.code === 'depth_data_unbounded')!;
  expect(unbounded.question).toMatch(/\S/);
}

function reqDepth004A2(): void {
  const two = [requirement({ ...THIN }), requirement({ ...THIN, id: 'REQ-T-002' })].join('\n');
  const root = project({ 'specs/t.md': spec(two) });
  const report = JSON.parse(JSON.stringify(lintSpecs(['specs/t.md'], { projectRoot: root, resolveRequirementCommits: false })));
  expect(report.questions.length).toBeGreaterThanOrEqual(2);
  expect(new Set(report.questions).size).toBe(report.questions.length);
  expect(report.questions.filter((q: string) => q.includes('business rules')).length).toBe(2);
}

function reqDepth004A3(): void {
  const score = (source: string) => lintDepth(extract(source), source).score;
  const complete = shippedExample();
  expect(score(complete)).toBe(100);
  expect(score(complete.replace('depth: full\n', ''))).toBe(100);
  expect(score(spec(THIN))).toBeLessThanOrEqual(20);
  expect(score(spec(THIN, null))).toBeLessThanOrEqual(20);
  expect(score(spec(THIN))).toBeGreaterThanOrEqual(0);
  const root = project({ 'specs/empty.md': '---\nid: E-DOC\ndepth: full\n---\n\n<!-- id: E-DOC -->\n# Empty\n', 'specs/t.md': spec(THIN) });
  const report = lintSpecs(['specs/empty.md', 'specs/t.md'], { projectRoot: root, resolveRequirementCommits: false });
  expect(report.files.find((f) => f.filePath === 'specs/empty.md')!.depth).toBeUndefined();
  expect(report.files.find((f) => f.filePath === 'specs/t.md')!.depth).toEqual({ declared: 'full', score: expect.any(Number) });
}

function reqDepth004A4(): void {
  const root = project({ 'specs/pay.md': shippedExample(), 'specs/t.md': spec(THIN), 'specs/plain.md': spec(THIN, 'legacy — fixture').replace('Non-goals: scheduled transfers. ', '') });
  const text = (file: string) => formatLintReport(lintSpecs([file], { projectRoot: root, resolveRequirementCommits: false }));
  expect(text('specs/pay.md')).toContain('depth score 100');
  const thin = text('specs/t.md').split('\n');
  const at = thin.findIndex((l) => l.includes('depth_rules_missing'));
  expect(thin[at + 1]!.trim().startsWith('fix:')).toBe(true);
  // a finding with no hint prints no "fix:" line
  const plain = text('specs/plain.md');
  expect(plain).toContain('spec_missing_non_goals');
  expect(plain.split('\n').filter((l) => l.trim().startsWith('fix:'))).toHaveLength(0);
}

/** A spec text built from small arbitrary parts: 0..6 requirements with 0..4 rules, 0..3 data bullets, 0..3 examples, 0..4 criteria. */
const arbitrarySpec = fc
  .array(
    fc.record({
      rules: fc.array(fc.constantFrom('R1: The amount is from 0.01 to 50000.00.', 'R2: It is handled properly.', 'R3: A refusal returns `E1`.', 'not a rule'), { maxLength: 4 }),
      data: fc.array(fc.constantFrom('amount: decimal; 0.01..50000.00', 'fee: decimal', 'currency: enum; EUR | USD', 'none — no inputs', 'note: string'), { maxLength: 3 }),
      examples: fc.array(fc.constantFrom('E1 (R1): given 100.00; when 0.01 is sent; then 99.99 is left', 'E2: no shape', 'E3 (R9): given a; when b; then refused'), { maxLength: 3 }),
      criteria: fc.array(fc.constantFrom('A transfer of 0.01 succeeds (rules: R1)', 'It works', 'A value of 50000.00 is refused (rules: R3)', 'Fine (rules: R7)'), { maxLength: 4 }),
      intent: fc.subarray(FULL.intent),
    }),
    { maxLength: 6 },
  )
  .map((reqs) => spec(reqs.map((r, i) => requirement({ ...r, id: `REQ-T-00${i + 1}` })).join('\n')));

function reqDepth004P1(): void {
  fc.assert(
    fc.property(arbitrarySpec, (source) => {
      const first = lintDepth(extract(source), source);
      const second = lintDepth(extract(source), source);
      if (first.requirements.length === 0) return first.score === null;
      const score = depthScore(first.requirements)!;
      return Number.isInteger(score) && score >= 0 && score <= 100 && JSON.stringify(first.findings) === JSON.stringify(second.findings);
    }),
    { numRuns: 150 },
  );
}

function reqDepth004P2(): void {
  fc.assert(
    fc.property(arbitrarySpec, (source) =>
      lintDepth(extract(source), source)
        .findings.filter((f) => f.code.startsWith('depth_'))
        .every((f) => f.hint.trim().length > 0),
    ),
    { numRuns: 150 },
  );
}

// ---------------------------------------------------------------- REQ-DEPTH-005

function harvestOf(source: string, id = 'REQ-T-001') {
  return harvestSignals(requirementSlice(extract(source), source, id)!);
}

function reqDepth005A1(): void {
  const { signals } = harvestOf(spec());
  const keys = signals.map((s) => s.key);
  expect(keys).toContain('spec:rule:REQ-T-001:R1');
  expect(keys).toContain('spec:rule:REQ-T-001:R2');
  expect(keys).toContain('spec:data:REQ-T-001:amount');
  expect(signals.find((s) => s.key === 'spec:data:REQ-T-001:amount')!.text).toContain('0.01..50000.00');
  // nothing in the depth sections becomes a generic number / word signal
  expect(keys.filter((k) => k.startsWith('spec:number:REQ-T-001:') || k.startsWith('spec:word:REQ-T-001:'))).toEqual([]);
  expect(keys).not.toContain('spec:number:REQ-T-001:0.01');
}

function reqDepth005A2(): void {
  const root = project({
    'specs/t.md': spec(),
    'specs/domain/limits.md': '---\nid: DOM-PAY-001\ntype: rule\nparent_id: REQ-T-001\n---\n\n# Daily transfer limit\n\nA customer moves at most 100000.00 EUR per day across all transfers.\n',
  });
  for (const args of [['prompt', 'REQ-T-001'], ['prompt', 'REQ-T-001', '--critic']]) {
    const out = runPropertiesCli(args, { projectRoot: root }).output;
    expect(out).toContain('R1: The amount is from 0.01 to 50000.00 EUR.');
    expect(out).toContain('amount: decimal; 0.01..50000.00');
    expect(out).toContain('from DATA');
    expect(out).toContain('100000.00 EUR per day');
  }
}

function reqDepth005A3(): void {
  const thin = spec(THIN);
  const { signals } = harvestOf(thin);
  expect(signals.filter((s) => s.source === 'rule' || s.source === 'data')).toEqual([]);
  // the generic scan still sees a thin requirement's own numbers
  expect(signals.map((s) => s.key)).toContain('spec:number:REQ-T-001.A1:10');
  // a requirement with 200 rules is harvested, not refused
  const many = spec({ rules: Array.from({ length: 200 }, (_, i) => `R${i + 1}: Limit ${i + 1} applies.`) });
  expect(harvestOf(many).signals.filter((s) => s.source === 'rule')).toHaveLength(200);
  // an existing spec's ledger gains no required row from this change
  const before = harvestOf(thin).signals.map((s) => s.key);
  expect(before.some((k) => k.startsWith('spec:rule:') || k.startsWith('spec:data:'))).toBe(false);
}

function reqDepth005A4(): void {
  const withProperty = (inputs: string) =>
    spec(requirement({}).replace('properties: none — fixture', '').trimEnd() + [
      '',
      '## Properties',
      '<!-- id: REQ-T-001.P1 -->',
      '- For every accepted transfer, the source balance afterwards is 0.00 or more.',
      '  kind: invariant',
      '  target: new:src/pay/transfer.ts:transfer',
      `  inputs: ${inputs}`,
      '  oracle: sourceAfter >= 0',
      '  covers: A1',
      '',
    ].join('\n'));
  const missing = (inputs: string) => lint(withProperty(inputs)).filter((f) => f.code === 'prop_inputs_missing');
  expect(missing('none — bounds pending open questions')).toHaveLength(1);
  // A literal value of the domain, quoted, is not open wording.
  expect(missing('status one of `Killed`, `Survived`, `Pending`; mutants 0..40 entries')).toHaveLength(0);
  expect(missing('amount 0.01..50000.00 at 2 dp')).toHaveLength(0);
}

// ---------------------------------------------------------------- REQ-DEPTH-006

function casesOf(parts: Parts) {
  const source = spec(parts);
  return deriveCases('REQ-T-001', requirementDepth(extract(source), source, 'REQ-T-001'));
}

function reqDepth006A1(): void {
  const cases = casesOf({});
  expect(cases.filter((c) => c.kind === 'example').map((c) => c.id)).toEqual(['REQ-T-001.E1', 'REQ-T-001.E2']);
  const boundary = cases.filter((c) => c.kind === 'boundary' && c.field === 'amount').map((c) => c.text);
  expect(boundary).toHaveLength(4);
  expect(boundary.join('\n')).toMatch(/= 0\.01 /);
  expect(boundary.join('\n')).toMatch(/= 50000\.00 /);
  expect(boundary.join('\n')).toContain('below 0.01');
  expect(boundary.join('\n')).toContain('above 50000.00');
  const root = project({ 'specs/t.md': spec() });
  const plan = formatEvidencePlan(assessReadinessFromFile(root, 'REQ-T-001'));
  expect(plan).toContain('READY=yes');
  expect(plan).toContain('Cases to test');
  expect(plan).toContain('REQ-T-001.E2');
}

function reqDepth006A2(): void {
  const cases = casesOf({ data: [FULL.data[0]!, 'currency: enum; EUR | USD', 'note: string; length 0..140'] });
  const enums = cases.filter((c) => c.kind === 'enum').map((c) => c.text);
  expect(enums).toHaveLength(3);
  expect(enums.slice(0, 2)).toEqual(['currency = EUR', 'currency = USD']);
  expect(enums[2]).toContain('outside');
  const lengths = cases.filter((c) => c.kind === 'length').map((c) => c.text);
  expect(lengths.map((t) => t.match(/length (\d+)/)![1])).toEqual(['0', '140', '141']);
  // an enum of 50 values is accepted; -1e15..1e15 gives 4 boundary cases
  const many = casesOf({ data: [`code: enum; ${Array.from({ length: 50 }, (_, i) => `V${i}`).join(' | ')}`, 'a: decimal; -1e15..1e15'] });
  expect(many.filter((c) => c.kind === 'enum')).toHaveLength(51);
  expect(many.filter((c) => c.kind === 'boundary')).toHaveLength(4);
}

function reqDepth006A3(): void {
  expect(casesOf(THIN)).toEqual([]);
  const root = project({ 'specs/t.md': spec(THIN, 'legacy — fixture') });
  const plan = formatEvidencePlan(assessReadinessFromFile(root, 'REQ-T-001'));
  expect(plan).toContain('READY=yes');
  expect(plan).not.toContain('Cases to test');
}

function reqDepth006A4(): void {
  const withTests = (depth: string | null) =>
    spec({ extra: 'verifies:\n  - __tests__/t.test.ts:transfersTheMinimum\n' }, depth);
  const root = project({ '__tests__/t.test.ts': "function transfersTheMinimum() {}\nit('REQ-T-001.A1 REQ-T-001.E1: the minimum', transfersTheMinimum);\n" });
  const findings = checkExampleCoverage(root, withTests('full'), 'REQ-T-001');
  expect(findings).toHaveLength(1);
  expect(findings[0]!.message).toContain('REQ-T-001.E2');
  expect(checkExampleCoverage(root, withTests(null), 'REQ-T-001')).toEqual([]);
  // E1 must not satisfy E10
  const ten = spec({ examples: [...FULL.examples, ...Array.from({ length: 8 }, (_, i) => `E${i + 3} (R1): given 1.00; when 0.01 is sent; then 0.99 is left`)], extra: 'verifies:\n  - __tests__/t.test.ts:transfersTheMinimum\n' });
  expect(checkExampleCoverage(root, ten, 'REQ-T-001').map((f) => f.message.split(' ')[0])).toContain('REQ-T-001.E10');
}

function reqDepth006A5(): void {
  const read = (name: string) => fs.readFileSync(path.join(__dirname, '..', 'src', 'workflows', 'defaults', name), 'utf-8');
  const build = YAML.parse(read('specship-build.yaml')) as { nodes: Array<{ id: string; allowed_tools?: string[]; prompt?: string }> };
  const testsFirst = build.nodes.find((n) => n.id === 'tests_first')!;
  expect(testsFirst.allowed_tools).toContain('specship_ready');
  expect(testsFirst.prompt).toContain('$INPUT.SPEC_ID.E<n>');
  expect(testsFirst.prompt).toContain('boundary');
  // a step that names no case list would not pass
  expect('Write the tests.').not.toContain('boundary');
  expect(read('spec-implement.yaml').split('Cases to test').length - 1).toBe(2);
}

describe('depth sections are part of the spec format (REQ-DEPTH-001)', () => {
  it('REQ-DEPTH-001.A1 REQ-DEPTH-001.E1: the four headings need no id and add no node', reqDepth001A1);
  it('REQ-DEPTH-001.A2 REQ-DEPTH-001.E2: any other id-less heading is still an error', reqDepth001A2);
  it('REQ-DEPTH-001.A3 REQ-DEPTH-001.E3: every bullet shape parses; a bullet that fits none is reported', reqDepth001A3);
  it('REQ-DEPTH-001.A4: the rules tag and the data waiver parse', reqDepth001A4);
});

describe('a depth: full spec states intent, rules, data and examples (REQ-DEPTH-002)', () => {
  it('REQ-DEPTH-002.A1 REQ-DEPTH-002.E1: missing intent keys are named', reqDepth002A1);
  it('REQ-DEPTH-002.A2 REQ-DEPTH-002.E2: missing rules, data and examples are errors', reqDepth002A2);
  it('REQ-DEPTH-002.A3 REQ-DEPTH-002.E3: a typed field needs a domain', reqDepth002A3);
  it('REQ-DEPTH-002.A4 REQ-DEPTH-002.E4: undeclared warns, legacy is exempt, anything else is invalid', reqDepth002A4);
});

describe('rules, criteria and examples trace to each other (REQ-DEPTH-003)', () => {
  it('REQ-DEPTH-003.A1 REQ-DEPTH-003.E1: uncovered rule, unanchored criterion, unknown rule', reqDepth003A1);
  it('REQ-DEPTH-003.A2 REQ-DEPTH-003.E2: an example names its rule and has given, when, then', reqDepth003A2);
  it('REQ-DEPTH-003.A3 REQ-DEPTH-003.E3: a vague word is refused outside backticks', reqDepth003A3);
  it('REQ-DEPTH-003.A4 REQ-DEPTH-003.E4 REQ-DEPTH-003.E5: both bounds of a range appear, compared by value', reqDepth003A4);
  it('REQ-DEPTH-003.A5 REQ-DEPTH-003.E6: inputs need a failure case; a criterion with no value warns', reqDepth003A5);
  it('REQ-DEPTH-003.A6 REQ-DEPTH-003.E7: an open marker in a rule, data bullet or example is an error', reqDepth003A6);
});

describe('findings carry their fix and the lint reports a score (REQ-DEPTH-004)', () => {
  it('REQ-DEPTH-004.A1 REQ-DEPTH-004.E1: every depth finding has a hint; missing information has a question', reqDepth004A1);
  it('REQ-DEPTH-004.A2 REQ-DEPTH-004.E2: the report lists each question once', reqDepth004A2);
  it('REQ-DEPTH-004.A3 REQ-DEPTH-004.E3: the complete example scores 100, a thin spec 20 or less', reqDepth004A3);
  it('REQ-DEPTH-004.A4 REQ-DEPTH-004.E4: the text report prints the fix and the score', reqDepth004A4);
  it('REQ-DEPTH-004.P1: the score is a whole number 0..100 and the lint is deterministic', reqDepth004P1);
  it('REQ-DEPTH-004.P2: every depth finding carries a hint', reqDepth004P2);
});

describe('the harvest and the property prompt use rules and data (REQ-DEPTH-005)', () => {
  it('REQ-DEPTH-005.A1 REQ-DEPTH-005.E1: one signal per rule and per data field', reqDepth005A1);
  it('REQ-DEPTH-005.A2 REQ-DEPTH-005.E2: the prompts print the rules, the data and the domain fact bodies', reqDepth005A2);
  it('REQ-DEPTH-005.A3 REQ-DEPTH-005.E3: a spec with no depth section harvests as before', reqDepth005A3);
  it('REQ-DEPTH-005.A4 REQ-DEPTH-005.E4: a property with no input domain is refused', reqDepth005A4);
});

describe('the plan lists the cases and postcheck wants a test per example (REQ-DEPTH-006)', () => {
  it('REQ-DEPTH-006.A1 REQ-DEPTH-006.E1: example cases and four boundary cases per range', reqDepth006A1);
  it('REQ-DEPTH-006.A2 REQ-DEPTH-006.E2: enum and length cases', reqDepth006A2);
  it('REQ-DEPTH-006.A3 REQ-DEPTH-006.E3: no depth section, no cases', reqDepth006A3);
  it('REQ-DEPTH-006.A4 REQ-DEPTH-006.E4: an example no test names is reported', reqDepth006A4);
  it('REQ-DEPTH-006.A5 REQ-DEPTH-006.E5: the test-writing steps read the plan and its cases', reqDepth006A5);
});
