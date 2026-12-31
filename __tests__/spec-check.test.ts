/**
 * REQ-TOOLFIT-012 — a spec edit returns its own lint and gate result
 * (specs/lite-tool-fit.md). The lint, the ledger command and the spec gate are
 * stood in for by a recording runner, so no built CLI is needed.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as fc from 'fast-check';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ToolResult } from '../src/mcp/tools';
import { SPEC_CHECK_MAX_CHARS, SPEC_CHECK_MAX_REQUIREMENTS, handleBatchTool, lineChanges, specCheck } from '../src/mcp/batch-tools';
import { SERVER_INSTRUCTIONS, STANDARD_SERVER_INSTRUCTIONS } from '../src/mcp/server-instructions';

interface Finding {
  code: string;
  severity: 'error' | 'warning';
  line?: number;
  specId?: string;
  message: string;
  hint?: string;
  question?: string;
}
interface Call {
  tool: string;
  args: Record<string, unknown>;
}

let proj: string;
const KNOWN = new Set(['specship_lint', 'specship_ready', 'specship_cli_run', 'specship_edit', 'specship_read']);
const GATE =
  'READY=yes REQ-T-001\nEvidence plan (criterion → required evidence kind → suggested test function):\n- REQ-T-001.A1 → unit → reqT001A1\n' +
  'Values to confirm with the developer (stated in the spec, not in the ticket):\n- 50 — rule R6\n';

const textOf = (r: ToolResult): string => r.content.map((c) => (c.type === 'text' ? c.text : '')).join('\n');
const text = (t: string): ToolResult => ({ content: [{ type: 'text', text: t }] });

function lintReport(file: string, findings: Finding[]): ToolResult {
  const errorCount = findings.filter((f) => f.severity === 'error').length;
  const warningCount = findings.length - errorCount;
  return text(
    JSON.stringify({
      exitCode: errorCount ? 1 : 0,
      result: {
        files: [{ filePath: file, findings, errorCount, warningCount, depth: { declared: 'full', score: 91 } }],
        errorCount,
        warningCount,
        next: errorCount ? { fixNow: errorCount, askDeveloper: 0, instruction: `${errorCount} error(s) can be fixed now.` } : undefined,
      },
    }),
  );
}

/** A runner that answers each lint call with the next report (the last one repeats). */
function runner(file: string, reports: Finding[][]): { run: (tool: string, args: Record<string, unknown>) => Promise<ToolResult>; calls: Call[] } {
  const calls: Call[] = [];
  let lints = 0;
  const run = async (tool: string, args: Record<string, unknown>): Promise<ToolResult> => {
    calls.push({ tool, args });
    if (tool === 'specship_lint') return lintReport(file, reports[Math.min(lints++, reports.length - 1)]!);
    if (tool === 'specship_cli_run') return text('exit code 0\nWrote specs/ledgers/REQ-T-001.yaml — 3 row(s) filled from the spec; 1 row(s) still need a disposition.');
    if (tool === 'specship_ready') return text(GATE.replace(/REQ-T-001/g, String(args.specId)));
    return text('');
  };
  return { run, calls };
}

const specWith = (requirements: number): string =>
  `---\nid: T-DOC\ntitle: Refunds\n---\n\n<!-- id: T-DOC -->\n# Refunds\n` +
  Array.from({ length: requirements }, (_, i) => `\n<!-- id: REQ-T-00${i + 1} -->\n## Refund rule ${i + 1} MUST hold\n\n<!-- id: REQ-T-00${i + 1}.A1 -->\n- It holds.\n`).join('');

const ONE_ERROR: Finding = { code: 'depth_boundary_uncovered', severity: 'error', line: 45, specId: 'REQ-T-001', message: 'the highest allowed value appears in no example.', hint: 'Add an example that uses it.' };

function setState(state: Record<string, unknown>): void {
  fs.mkdirSync(path.join(proj, '.specship', 'session'), { recursive: true });
  fs.writeFileSync(path.join(proj, '.specship', 'session', 'work.json'), JSON.stringify(state));
}

beforeEach(() => {
  proj = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'spec-check-')));
  fs.mkdirSync(path.join(proj, '.specship'), { recursive: true });
});
afterEach(() => {
  fs.rmSync(proj, { recursive: true, force: true });
});

const edit = (edits: unknown[], run: (tool: string, args: Record<string, unknown>) => Promise<ToolResult>): Promise<ToolResult> =>
  handleBatchTool('specship_edit', { edits }, proj, run, KNOWN);

async function reqToolfit012A1(): Promise<void> {
  const r = runner('specs/refunds.md', [[ONE_ERROR]]);
  const res = await edit([{ path: 'specs/refunds.md', content: specWith(1) }], r.run);
  const out = textOf(res);
  expect(res.isError).toBeFalsy();
  expect(fs.existsSync(path.join(proj, 'specs', 'refunds.md'))).toBe(true);
  for (const part of ['Spec check', '1 error(s)', 'depth score 91', 'depth_boundary_uncovered:45', 'fix: Add an example that uses it.']) expect(out).toContain(part);
  // What the developer must be asked travels with the finding.
  const asked = runner('specs/refunds.md', [[{ ...ONE_ERROR, question: 'Which error wins?' }]]);
  expect(textOf(await edit([{ path: 'specs/refunds.md', content: `${specWith(1)}\n` }], asked.run))).toContain('ask the developer: Which error wins?');

  // A source file alone: no check, and no lint call.
  setState({ state: 'building', stage: 'implement', requirement: 'REQ-T-001' });
  const src = runner('specs/refunds.md', [[]]);
  const srcRes = await edit([{ path: 'src/a.ts', content: 'export const a = 1;\n' }], src.run);
  expect(srcRes.isError).toBeFalsy();
  expect(textOf(srcRes)).not.toContain('Spec check');
  expect(src.calls).toEqual([]);

  // The ledger of a requirement checks the spec that owns it.
  const led = runner('specs/refunds.md', [[]]);
  const ledRes = await edit([{ path: 'specs/ledgers/REQ-T-001.yaml', content: 'requirement: REQ-T-001\n' }], led.run);
  expect(textOf(ledRes)).toContain('Spec check');
  expect(led.calls[0]).toEqual({ tool: 'specship_lint', args: { paths: ['specs/refunds.md'] } });
}

async function reqToolfit012A2(): Promise<void> {
  const ledger: Finding = { code: 'prop_ledger_incomplete', severity: 'error', line: 21, specId: 'REQ-T-001', message: 'REQ-T-001 has properties but no ledger.' };
  const r = runner('specs/refunds.md', [[ledger], [ONE_ERROR]]);
  const out = textOf(await edit([{ path: 'specs/refunds.md', content: specWith(1) }], r.run));
  expect(r.calls.filter((c) => c.tool === 'specship_cli_run').map((c) => c.args)).toEqual([{ command: 'properties', args: ['ledger', 'REQ-T-001', '--write'] }]);
  expect(r.calls.filter((c) => c.tool === 'specship_lint')).toHaveLength(2);
  expect(out).toContain('ledger REQ-T-001: Wrote specs/ledgers/REQ-T-001.yaml');
  // The second lint is the one reported.
  expect(out).toContain('depth_boundary_uncovered:45');
  expect(out).not.toContain('prop_ledger_incomplete');
  // Rows the command left empty: the fix is to fill them, not to run it again.
  const left = runner('specs/refunds.md', [[ledger], [ledger]]);
  const leftOut = textOf(await edit([{ path: 'specs/refunds.md', content: `${specWith(1)}\n` }], left.run));
  expect(leftOut).toContain('prop_ledger_incomplete:21');
  expect(leftOut).toContain('do not run the ledger command');
  expect(leftOut).toContain('specs/ledgers/REQ-T-001.yaml');
}

async function reqToolfit012A3(): Promise<void> {
  const gates = (calls: Call[]): string[] => calls.filter((c) => c.tool === 'specship_ready').map((c) => String(c.args.specId));
  const clean = runner('specs/refunds.md', [[]]);
  const out = textOf(await edit([{ path: 'specs/refunds.md', content: specWith(1) }], clean.run));
  expect(gates(clean.calls)).toEqual(['REQ-T-001']);
  expect(out).toContain('READY=yes REQ-T-001');
  expect(out).toContain('Values to confirm');
  expect(out).toContain('- 50 — rule R6');
  expect(out).not.toContain('Evidence plan');

  const failing = runner('specs/refunds.md', [[ONE_ERROR]]);
  await edit([{ path: 'specs/refunds.md', content: specWith(2) }], failing.run);
  expect(gates(failing.calls)).toEqual([]);

  const five = runner('specs/refunds.md', [[]]);
  const fiveOut = textOf(await edit([{ path: 'specs/refunds.md', content: specWith(5) }], five.run));
  expect(gates(five.calls)).toHaveLength(5);
  expect(fiveOut).not.toContain('were not gated');

  const six = runner('specs/refunds.md', [[]]);
  const sixOut = textOf(await edit([{ path: 'specs/refunds.md', content: specWith(6) }], six.run));
  expect(gates(six.calls)).toHaveLength(SPEC_CHECK_MAX_REQUIREMENTS);
  expect(sixOut).toContain('1 more requirement(s) were not gated');
}

async function reqToolfit012A4(): Promise<void> {
  fs.mkdirSync(path.join(proj, 'specs'), { recursive: true });
  fs.writeFileSync(path.join(proj, 'specs', 'refunds.md'), specWith(1));
  const checkOf = async (message: string): Promise<string> =>
    (await specCheck(proj, ['specs/refunds.md'], runner('specs/refunds.md', [[{ code: 'long_finding', severity: 'error', message }]]).run))!;
  const base = (await checkOf('')).length;
  const whole = await checkOf('x'.repeat(SPEC_CHECK_MAX_CHARS - base));
  expect(whole).toHaveLength(6000);
  expect(whole).not.toContain('[…cut');
  const over = await checkOf('x'.repeat(SPEC_CHECK_MAX_CHARS - base + 1));
  expect(over.slice(0, 6000)).toBe(whole.slice(0, 6000 - '\nNext: 1 error(s) can be fixed now.'.length) + 'x' + '\nNext: 1 error(s) can be fixed now.'.slice(0, -1));
  expect(over.slice(6000)).toBe('\n[…cut: call specship_lint {paths: ["specs/refunds.md"]} for the rest]');
}

async function reqToolfit012A5(): Promise<void> {
  fs.mkdirSync(path.join(proj, 'specs'), { recursive: true });
  const three = '# Refunds\n\nA refund above 100 is refused.\n';
  fs.writeFileSync(path.join(proj, 'specs', 'refunds.md'), three);
  const quiet = runner('specs/refunds.md', [[ONE_ERROR]]);
  const whole = textOf(await edit([{ path: 'specs/refunds.md', content: three.replace('100', '250') }], quiet.run));
  expect(whole).toContain('(rewritten, 3 lines: the content you sent; 1 line(s) added, 1 removed)');
  expect(whole).not.toContain('A refund above 250 is refused.');
  // The same change as a replacement is a diff.
  const part = textOf(await edit([{ path: 'specs/refunds.md', old_string: 'above 250', new_string: 'above 300' }], quiet.run));
  expect(part).toContain('A refund above 300 is refused.');
  expect(part).not.toContain('rewritten');

  const start = fs.readFileSync(path.join(__dirname, '..', 'commands', 'specship', 'start.md'), 'utf8');
  for (const body of [start, SERVER_INSTRUCTIONS, STANDARD_SERVER_INSTRUCTIONS]) expect(body).toContain('Spec check');
}

async function reqToolfit012P1(): Promise<void> {
  fs.mkdirSync(path.join(proj, 'specs'), { recursive: true });
  const finding = fc.record({
    code: fc.stringMatching(/^[a-z]{3,12}$/),
    severity: fc.constantFrom<'error' | 'warning'>('error', 'warning'),
    message: fc.string({ minLength: 0, maxLength: 1200 }),
  });
  await fc.assert(
    fc.asyncProperty(fc.array(finding, { minLength: 0, maxLength: 8 }), fc.integer({ min: 0, max: 7 }), async (findings, requirements) => {
      fs.writeFileSync(path.join(proj, 'specs', 'refunds.md'), specWith(requirements));
      const r = runner('specs/refunds.md', [findings]);
      const out = (await specCheck(proj, ['specs/refunds.md'], r.run))!;
      const errors = findings.filter((f) => f.severity === 'error').length;
      const gated = r.calls.filter((c) => c.tool === 'specship_ready').length;
      expect(gated).toBe(errors === 0 ? Math.min(5, requirements) : 0);
      const cut = out.indexOf('\n[…cut: call specship_lint');
      expect((cut === -1 ? out : out.slice(0, cut)).length).toBeLessThanOrEqual(6000);
      if (cut === -1) for (const f of findings) expect(out).toContain(`${f.severity} ${f.code}`);
      expect(out.startsWith('Spec check')).toBe(true);
    }),
    { numRuns: 60 },
  );
  // A rewrite's counts are the lines each text holds that the other does not.
  const lines = fc.array(fc.constantFrom('a', 'b', 'c', ''), { minLength: 0, maxLength: 30 });
  fc.assert(
    fc.property(lines, lines, (before, after) => {
      const { added, removed } = lineChanges(before.join('\n'), after.join('\n'));
      expect(added - removed).toBe(Math.max(after.length, 1) - Math.max(before.length, 1));
      expect(added).toBeGreaterThanOrEqual(0);
      expect(removed).toBeGreaterThanOrEqual(0);
      if (before.join('\n') === after.join('\n')) expect(added + removed).toBe(0);
    }),
  );
}

describe('a spec edit returns its own lint and gate result (REQ-TOOLFIT-012)', () => {
  it('REQ-TOOLFIT-012.A1 REQ-TOOLFIT-012.E1 REQ-TOOLFIT-012.E4: a spec or ledger edit ends with the check, a source edit does not', reqToolfit012A1);
  it('REQ-TOOLFIT-012.A2 REQ-TOOLFIT-012.E2: the ledger the lint asks for is written and the lint runs again', reqToolfit012A2);
  it('REQ-TOOLFIT-012.A3 REQ-TOOLFIT-012.E3: the gate runs only on a clean lint, for at most five requirements, without the plan', reqToolfit012A3);
  it('REQ-TOOLFIT-012.A4 REQ-TOOLFIT-012.E5: a check of 6000 characters is whole and one of 6001 is cut', reqToolfit012A4);
  it('REQ-TOOLFIT-012.A5 REQ-TOOLFIT-012.E6 REQ-TOOLFIT-012.E7: a whole file sent is reported in one line; the texts name the check', reqToolfit012A5);
  it('REQ-TOOLFIT-012.P1: every check lists its findings, fits, and gates only a clean lint', reqToolfit012P1);
});
