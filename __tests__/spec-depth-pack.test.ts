/**
 * The authoring pack leads the model through intent capture and a lint loop
 * (DEPTH-DOC, REQ-DEPTH-007). These pin the shipped text and lint the shipped
 * example, so the pack cannot drift from the contract it teaches.
 */
import { describe, it, expect, afterEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as YAML from 'yaml';
import { MarkdownSpecExtractor } from '../src/extraction/specs/markdown-spec-extractor';
import { lintSpecSource } from '../src/spec-lint/lint';
import { lintDepth } from '../src/spec-depth/lint';
import { AUTHORING_STEPS, INTERVIEW_ORDER, MAX_LINT_ROUNDS, MAX_QUESTIONS_PER_MESSAGE, SPEC_TEMPLATE } from '../src/spec-depth/template';
import { SHIPPED_SKILLS } from '../src/installer/targets/pack';
import { renderServerInstructions } from '../src/mcp/server-instructions';
import { runStart } from '../src/lifecycle/start';

const ROOT = path.join(__dirname, '..');
const read = (rel: string): string => fs.readFileSync(path.join(ROOT, rel), 'utf-8');
const fenced = (md: string): string => md.match(/```markdown\n([\s\S]*?)\n```/)![1]!;

const tmpDirs: string[] = [];
afterEach(() => {
  for (const d of tmpDirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

function reqDepth007A1(): void {
  const example = fenced(read('skills/spec-author/references/example.md'));
  const findings = lintSpecSource('specs/pay.md', example);
  expect(findings.filter((f) => f.severity === 'error')).toEqual([]);
  expect(lintDepth(new MarkdownSpecExtractor('specs/pay.md', example).extract(), example).score).toBe(100);

  const template = read('skills/spec-author/references/template.md');
  expect(template).toContain('depth: full');
  for (const h of ['## Intent', '## Rules', '## Data', '## Examples']) expect(template).toContain(h);
  // one template: the skill's file and what `specship start` prints
  expect(fenced(template)).toBe(SPEC_TEMPLATE);
  for (const f of ['spec-author/references/template.md', 'spec-author/references/example.md']) expect(SHIPPED_SKILLS).toContain(f);
}

async function reqDepth007A1Start(): Promise<void> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'depth-start-'));
  tmpDirs.push(dir);
  const out = (await runStart({ projectRoot: dir, arg: 'Customers can move money between their own accounts' })).lines.join('\n');
  expect(out).toContain('at most 7 questions');
  expect(out.indexOf(SPEC_TEMPLATE)).toBeGreaterThan(out.indexOf('at most 7 questions'));
  expect(out).toContain('depth: full');
}

function reqDepth007A2(): void {
  const skill = read('skills/spec-author/SKILL.md');
  const interview = skill.slice(skill.indexOf('### Step 3'), skill.indexOf('### Step 4 '));
  let last = -1;
  for (const key of INTERVIEW_ORDER) {
    const at = interview.indexOf(`**${key}**`);
    expect(at, key).toBeGreaterThan(last);
    last = at;
  }
  expect([MAX_QUESTIONS_PER_MESSAGE, MAX_LINT_ROUNDS]).toEqual([7, 5]);
  expect(skill).toContain('at most 7 questions');
  expect(skill).toContain('5 rounds');
  expect(AUTHORING_STEPS).toContain('at most 7 questions');
  expect(AUTHORING_STEPS).toContain('at most 5 rounds');
  // the draft step comes after the interview and before the lint loop
  expect(skill.indexOf('### Step 3 — Business interview')).toBeLessThan(skill.indexOf('### Step 4 — Draft from the template'));
  expect(skill.indexOf('### Step 4 — Draft from the template')).toBeLessThan(skill.indexOf('### Step 4a — Lint loop'));
  for (const cmd of ['spec', 'start']) {
    const body = read(`commands/specship/${cmd}.md`);
    for (const word of ['specship_lint', '`hint`', '`question`', 'depth: full', '5 rounds']) expect(body, `${cmd}: ${word}`).toContain(word);
    expect(body.match(/^allowed-tools: (.*)$/m)![1], cmd).toContain('mcp__specship__specship_lint');
  }
}

function reqDepth007A3(): void {
  const rubric = read('skills/spec-author/references/quality-rubric.md');
  const checklist = read('skills/spec-author/references/review-checklist.md');
  for (const text of [rubric, checklist]) {
    expect(text).not.toContain('Strip the narrative');
    expect(text).not.toContain('Body is concise');
  }
  expect(rubric).toContain('concrete values');
  // nothing in the pack tells the model to park a gap behind a marker any more
  for (const rel of ['skills/spec-author/SKILL.md', 'skills/spec-author/references/gap-questions.md']) {
    expect(read(rel), rel).not.toMatch(/\[needs (review|user confirmation)\]/);
  }
}

function reqDepth007A4(): void {
  const load = (text: string) => YAML.parse(text) as { nodes: Array<{ id: string; kind: string; run?: string; fix?: string; message?: string; max_attempts?: number; prompt?: string }> };
  const check = (text: string): void => {
    const wf = load(text);
    const ids = wf.nodes.map((n) => n.id);
    expect(ids.indexOf('intent')).toBeGreaterThan(-1);
    expect(ids.indexOf('intent')).toBeLessThan(ids.indexOf('draft'));
    const firstApproval = wf.nodes.find((n) => n.kind === 'approval')!;
    expect(firstApproval.message).toContain('$intent.output');
    const gates = wf.nodes.filter((n) => n.kind === 'gate');
    expect(gates).toHaveLength(1);
    expect(gates[0]!.run).toContain('lint');
    expect(gates[0]!.fix).toContain('$GATE_OUTPUT');
    expect(gates[0]!.max_attempts).toBe(5);
    const draft = wf.nodes.find((n) => n.id === 'draft')!;
    for (const part of ['depth: full', '## Intent', '## Rules', '## Data', '## Examples', '(rules: R1)']) expect(draft.prompt).toContain(part);
  };
  const shipped = read('src/workflows/defaults/spec-author.yaml');
  check(shipped);
  // a workflow with the gate removed is rejected by the same check
  const wf = load(shipped);
  const withoutGate = YAML.stringify({ ...wf, nodes: wf.nodes.filter((n) => n.kind !== 'gate') });
  expect(() => check(withoutGate)).toThrow();

  for (const tier of ['full', 'lite'] as const) {
    const sentence = renderServerInstructions(tier).split('\n').find((l) => l.includes('specship_lint'))!;
    expect(sentence, tier).toBeDefined();
    expect(sentence).toContain('hint');
    expect(sentence).toContain('question');
  }
}

describe('the authoring pack leads the model through intent and a lint loop (REQ-DEPTH-007)', () => {
  it('REQ-DEPTH-007.A1 REQ-DEPTH-007.E1: the shipped example lints clean and scores 100; one template', reqDepth007A1);
  it('REQ-DEPTH-007.A1 REQ-DEPTH-007.E5: specship start prints the steps and the template', reqDepth007A1Start);
  it('REQ-DEPTH-007.A2 REQ-DEPTH-007.E2: the interview order, 7 questions, 5 rounds; the commands run the lint loop', reqDepth007A2);
  it('REQ-DEPTH-007.A3 REQ-DEPTH-007.E3: the rubric keeps business detail', reqDepth007A3);
  it('REQ-DEPTH-007.A4 REQ-DEPTH-007.E4: the workflow asks first and gates on the lint; the server instructions say so', reqDepth007A4);
});
