/**
 * Discovery and critic prompts, the skill reference and the workflow steps
 * (PROP-DOC, REQ-PROP-010).
 */
import { describe, it, expect, afterEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as YAML from 'yaml';
import { CRITIC_PROMPT, DISCOVERY_PROMPT } from '../src/properties/prompts';
import { runPropertiesCli } from '../src/properties/cli';
import { PROPERTY_CATALOG, PROPERTY_KINDS } from '../src/properties/catalog';
import { PROPERTY_RULES } from '../src/properties/lint';
import { SHIPPED_SKILLS } from '../src/installer/targets/pack';
import { doc, fakeCodeView, goodProp, req } from './helpers/property-fixtures';

const ROOT = path.resolve(__dirname, '..');
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf-8');

const tmpDirs: string[] = [];
afterEach(() => {
  for (const d of tmpDirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});
function project(files: Record<string, string>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'prop-prompt-'));
  tmpDirs.push(dir);
  for (const [rel, body] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), body);
  }
  return dir;
}

const SPEC = doc(
  req({
    impl: ['src/pay.ts:transfer'],
    criteria: ['At most 5 transfers a minute are accepted.', 'An invalid amount is rejected with an error.'],
    properties: [goodProp()],
  })
);

function reqProp010A1(): void {
  for (const part of ['ROLE', 'INPUTS', 'METHOD', 'Pass 1  CRITERIA', 'Pass 2  TARGETS', 'Pass 3  SIGNALS', 'Pass 4  BUSINESS', 'Pass 5  SEQUENCES', 'Pass 6  MERGE', 'RULES', 'OUTPUT  exactly these four parts', '4. CONFLICTS']) {
    expect(DISCOVERY_PROMPT, part).toContain(part);
  }
  expect(DISCOVERY_PROMPT.indexOf('Pass 1')).toBeLessThan(DISCOVERY_PROMPT.indexOf('Pass 6'));
  const dir = project({ 'specs/pay.md': SPEC });
  const view = fakeCodeView([{ file: 'src/pay.ts', qname: 'transfer', signature: 'transfer(amount: number): Receipt', source: 'function transfer(amount) { return post(amount); }' }]);
  const out = runPropertiesCli(['prompt', 'REQ-PAY-001'], { projectRoot: dir, codeView: view });
  expect(out.exitCode).toBe(0);
  expect(out.output.startsWith(DISCOVERY_PROMPT)).toBe(true);
  expect(out.output).toContain('REQ-PAY-001.A1: At most 5 transfers a minute are accepted.');
  expect(out.output).toContain('src/pay.ts:transfer  — transfer(amount: number): Receipt');
  expect(out.output).toContain('function transfer(amount) { return post(amount); }');
  expect(out.output).toMatch(/S\d+ \[spec\] REQ-PAY-001\.A1 — At most 5 {2}\(key: spec:number:REQ-PAY-001\.A1:at most 5\)/);
  for (const k of PROPERTY_KINDS) expect(out.output).toContain(`  ${k} — `);
}

function reqProp010A2(): void {
  expect(CRITIC_PROMPT).toMatch(/DOES NOT APPLY/);
  expect(CRITIC_PROMPT).toMatch(/three defects/);
  expect(CRITIC_PROMPT).toMatch(/Draft a\s+property for each/);
  const dir = project({
    'specs/pay.md': SPEC,
    'specs/ledgers/REQ-PAY-001.yaml': YAML.stringify({ requirement: 'REQ-PAY-001', criteria: { A1: 'PROPERTY P1' } }),
  });
  const out = runPropertiesCli(['prompt', 'REQ-PAY-001', '--critic'], { projectRoot: dir });
  expect(out.output.startsWith(CRITIC_PROMPT)).toBe(true);
  expect(out.output).toContain('LEDGER');
  expect(out.output).toContain('A1: PROPERTY P1');
  expect(out.output).toContain('REQ-PAY-001.P1');
  const noLedger = runPropertiesCli(['prompt', 'REQ-PAY-001', '--critic'], { projectRoot: project({ 'specs/pay.md': SPEC }) });
  expect(noLedger.output).toContain('(no ledger yet)');
}

function reqProp010A3(): void {
  const ref = read('skills/spec-author/references/properties.md');
  expect(ref).toContain(DISCOVERY_PROMPT);
  expect(ref).toContain(CRITIC_PROMPT);
  for (const k of PROPERTY_CATALOG) expect(ref).toContain(`| \`${k.kind}\` | ${k.shape} |`);
  for (const rule of PROPERTY_RULES) expect(ref).toContain(`\`${rule}\``);
  expect(PROPERTY_RULES).toHaveLength(11);
  expect(ref).not.toContain('prop_excess');
  expect(ref).toContain('## Properties');
  expect(ref).toContain('specs/ledgers/<REQ-ID>.yaml');
  expect(ref).toContain('properties: none —');
  expect(SHIPPED_SKILLS).toContain('spec-author/references/properties.md');
}

function reqProp010A4(): void {
  const skill = read('skills/spec-author/SKILL.md');
  const step = skill.slice(skill.indexOf('### Step 4b'), skill.indexOf('### Step 5'));
  expect(step.length).toBeGreaterThan(0);
  for (const kind of PROPERTY_KINDS) expect(step).toContain(kind);
  // The skill calls the CLI through its MCP tool (REQ-CLITOOLS-006).
  for (const cmd of ['args: ["harvest"', 'args: ["prompt"', 'args: ["ledger"', '--critic']) {
    expect(step, cmd).toContain(cmd);
  }
  expect(step).toMatch(/FRESH\s+context/);
  expect(skill).toContain('| `references/properties.md` |');
}

function reqProp010A6(): void {
  const skill = read('skills/spec-author/SKILL.md');
  const step = skill.slice(skill.indexOf('### Step 4b'), skill.indexOf('### Step 5'));
  const ref = read('skills/spec-author/references/properties.md');
  const discovery = ref.slice(ref.indexOf('## Discovery'), ref.indexOf('### The discovery prompt'));
  for (const text of [step, discovery]) {
    expect(text).toMatch(/keep\s+every\s+relevant\s+property/i);
    expect(text).toMatch(/no\s+limit\s+on\s+(the|their)\s+number/i);
    expect(text).not.toMatch(/more\s+than\s+five|at\s+most\s+five|split\s+the\s+requirement/i);
  }
}

function reqProp010A5(): void {
  const wf = YAML.parse(read('src/workflows/defaults/spec-author.yaml')) as { nodes: Array<{ id: string; depends_on?: string[]; prompt?: string }> };
  const ids = wf.nodes.map((n) => n.id);
  const at = (id: string) => ids.indexOf(id);
  expect(at('properties_derive')).toBeGreaterThan(-1);
  expect(at('properties_derive')).toBeLessThan(at('properties_critic'));
  expect(at('properties_critic')).toBeLessThan(at('quality_review'));
  const critic = wf.nodes.find((n) => n.id === 'properties_critic')!;
  const review = wf.nodes.find((n) => n.id === 'quality_review')!;
  expect(review.depends_on).toEqual(['properties_critic']);
  expect(critic.depends_on).toEqual(['properties_derive']);
  // The critic reads the files on disk, never the deriving step's reasoning.
  expect(critic.prompt).not.toContain('$properties_derive.output');
  expect(critic.prompt).toContain('--critic');
}

describe('property prompts, skill and workflow (REQ-PROP-010)', () => {
  it('REQ-PROP-010.A1: the discovery prompt has six passes and four parts; the CLI fills its inputs', reqProp010A1);
  it('REQ-PROP-010.A2: the critic prompt disputes, names three defects per target and carries the ledger', reqProp010A2);
  it('REQ-PROP-010.A3: references/properties.md holds the format, catalog, both prompts, ledger and eleven rules', reqProp010A3);
  it('REQ-PROP-010.A4: the skill has a catalog-walk step and lists the reference', reqProp010A4);
  it('REQ-PROP-010.A6: the skill and the discovery steps keep every relevant property, no count limit', reqProp010A6);
  it('REQ-PROP-010.A5: the spec-author workflow runs derive then a context-free critic before quality review', reqProp010A5);
});
