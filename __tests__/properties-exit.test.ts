/**
 * Phase 3 exit, end to end on an indexed project (PROP-DOC, REQ-PROP-011).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as YAML from 'yaml';
import SpecShip from '../src';
import { runLintCli, type LintReport } from '../src/spec-lint/lint';
import { createIndexCodeView, type PropertyCodeView } from '../src/properties/code-view';
import { runPropertiesCli } from '../src/properties/cli';
import { prop } from './helpers/property-fixtures';

const SOURCE = `export function normalize(code: string): string {
  return code.trim().toUpperCase();
}

export function isValidCode(code: string): boolean {
  return /^[A-Z]{3}$/.test(normalize(code));
}
`;

function requirement(id: string, title: string, properties: string[]): string {
  return [
    `<!-- id: ${id} -->`,
    `## ${title}`,
    '',
    'implementations:',
    '  - src/codes.ts:isValidCode',
    '',
    'verifies:',
    '  - __tests__/codes.test.ts:codes',
    '',
    '## Acceptance',
    `<!-- id: ${id}.A1 -->`,
    '- A code that is not three letters is rejected as invalid.',
    ...(properties.length ? ['', '## Properties', ...properties] : []),
    '',
  ].join('\n');
}

const idempotent = (id: string, over: Record<string, string> = {}) =>
  prop(id, 'For every code, normalising twice gives the same code as normalising once.', {
    kind: 'idempotence',
    target: 'src/codes.ts:normalize',
    inputs: 'code string of length 0..10',
    oracle: 'normalize(normalize(c)) == normalize(c)',
    covers: 'A1',
    ...over,
  });

function specFile(fixed: boolean): string {
  return [
    '---',
    'id: CODES-DOC',
    'title: Codes',
    '---',
    '<!-- id: CODES-DOC -->',
    '# Codes',
    '',
    'Non-goals: none.',
    '',
    requirement('REQ-EXIT-001', 'Codes MUST be validated', fixed ? [idempotent('REQ-EXIT-001.P1')] : []),
    requirement('REQ-EXIT-002', 'Codes MUST be normalised', [
      idempotent('REQ-EXIT-002.P1', fixed ? {} : { target: 'src/codes.ts:normalise' }),
    ]),
    requirement('REQ-EXIT-003', 'Validation MUST be stable', [
      prop('REQ-EXIT-003.P1', 'For every code, validity does not depend on surrounding whitespace.', {
        kind: 'metamorphic',
        target: 'src/codes.ts:isValidCode',
        inputs: 'code string of length 0..10; padding of 0..3 spaces',
        oracle: fixed ? "isValidCode(' ' + c + ' ') == /^[A-Z]{3}$/.test(c.trim().toUpperCase())" : 'isValidCode(c) == isValidCode(c)',
        covers: 'A1',
      }),
    ]),
  ].join('\n');
}

let dir: string;
let ss: SpecShip;
let view: PropertyCodeView;

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'prop-exit-'));
  fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'specs'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'src', 'codes.ts'), SOURCE);
  ss = await SpecShip.init(dir);
  await ss.indexAll();
  view = createIndexCodeView(ss);
}, 60_000);

afterAll(() => {
  ss?.close();
  if (dir) fs.rmSync(dir, { recursive: true, force: true });
});

function lint(): { report: LintReport; exitCode: number } {
  const { output, exitCode } = runLintCli(['specs', '--json', '--no-suggest'], { projectRoot: dir, propertyCodeView: view });
  return { report: JSON.parse(output) as LintReport, exitCode };
}

const propErrors = (r: LintReport) =>
  r.files.flatMap((f) => f.findings).filter((f) => f.code.startsWith('prop_') && f.severity === 'error');

function reqProp011A1(): void {
  fs.writeFileSync(path.join(dir, 'specs', 'codes.md'), specFile(false));
  expect(view.findSymbols('src/codes.ts', 'normalize')).toHaveLength(1);
  const { report, exitCode } = lint();
  expect(exitCode).toBe(1);
  const errs = propErrors(report).map((f) => [f.code, f.specId]);
  expect(errs).toContainEqual(['prop_missing', 'REQ-EXIT-001']);
  expect(errs).toContainEqual(['prop_target_unresolved', 'REQ-EXIT-002.P1']);
  expect(errs).toContainEqual(['prop_oracle_tautology', 'REQ-EXIT-003.P1']);
}

function reqProp011A2(): void {
  fs.writeFileSync(path.join(dir, 'specs', 'codes.md'), specFile(true));
  for (const id of ['REQ-EXIT-001', 'REQ-EXIT-002', 'REQ-EXIT-003']) {
    expect(runPropertiesCli(['ledger', id, '--write'], { projectRoot: dir, codeView: view }).exitCode).toBe(0);
    const file = path.join(dir, 'specs', 'ledgers', `${id}.yaml`);
    const doc = YAML.parse(fs.readFileSync(file, 'utf-8'));
    for (const k of Object.keys(doc.criteria)) doc.criteria[k] = 'PROPERTY P1';
    for (const t of Object.keys(doc.targets)) for (const k of Object.keys(doc.targets[t])) doc.targets[t][k] = 'DOES NOT APPLY — fixture';
    for (const k of Object.keys(doc.signals)) doc.signals[k] = 'COVERED BY P1';
    fs.writeFileSync(file, YAML.stringify(doc));
  }
  const { report } = lint();
  expect(propErrors(report).map((f) => `${f.code} ${f.message}`)).toEqual([]);
}

describe('phase 3 exit on an indexed project (REQ-PROP-011)', () => {
  it('REQ-PROP-011.A1: lint blocks a missing property, an unresolved target and a tautological oracle', reqProp011A1);
  it('REQ-PROP-011.A2: with each case fixed and the ledgers complete, no property error remains', reqProp011A2);
});
