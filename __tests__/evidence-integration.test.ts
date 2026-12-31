/**
 * The integration evidence kind (PIPETRUST-DOC, REQ-PIPETRUST-009): declared
 * anywhere, derived only for `depth: full` specs, classified from the test
 * file, and accepted as proof of a `unit` requirement.
 */
import { describe, it, expect, afterEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { EVIDENCE_KINDS, classifyTestEvidence, evidenceSatisfies, requiredEvidenceKind, type EvidenceKind } from '../src/spec-quality/evidence-kind';
import { evidenceKindCoverage } from '../src/graph/spec-coverage';
import { lintSpecSource } from '../src/spec-lint/lint';
import { assessReadinessFromFile } from '../src/spec-quality/readiness';
import type { SpecLink } from '../src/types';

const tmpDirs: string[] = [];
afterEach(() => {
  for (const d of tmpDirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

const STORED = 'The redemption is stored in the database and survives a restart';

function reqPipetrust009A1(): void {
  expect(EVIDENCE_KINDS).toEqual(['unit', 'property', 'integration', 'e2e', 'contract']);
  expect(requiredEvidenceKind('10% off 1000 is 900 (evidence: integration)')).toBe('integration');
  const spec = (tag: string) =>
    `---\nid: T-DOC\ndepth: legacy — fixture\nproperties: none — fixture\n---\n<!-- id: T-DOC -->\n# T\n\nNon-goals: none. Test plan: one test.\n\n<!-- id: REQ-T-001 -->\n## The thing MUST work\n\n## Acceptance\n<!-- id: REQ-T-001.A1 -->\n- A value of 0 is refused ${tag}\n`;
  const unknown = (tag: string) => lintSpecSource('specs/t.md', spec(tag)).filter((f) => f.code === 'spec_unknown_evidence_kind');
  expect(unknown('(evidence: integration)')).toHaveLength(0);
  expect(unknown('(evidence: sideways)')).toHaveLength(1);
}

function reqPipetrust009A2(): void {
  const on = { deriveIntegration: true };
  expect(requiredEvidenceKind(STORED, on)).toBe('integration');
  expect(requiredEvidenceKind('An event is published to the orders topic with the amount 5.00', on)).toBe('integration');
  expect(requiredEvidenceKind('10% off 1000 is 900', on)).toBe('unit');
  expect(requiredEvidenceKind('For every order the stored total never goes below 0', on)).toBe('property');
  expect(requiredEvidenceKind(STORED, { ...on, linksUi: true })).toBe('e2e');
  expect(requiredEvidenceKind(STORED, { ...on, linksRoute: true })).toBe('contract');
  // derivation is off unless the spec is a depth spec: nothing existing changes
  expect(requiredEvidenceKind(STORED)).toBe('unit');
  // a word quoted in backticks is not the criterion speaking
  expect(requiredEvidenceKind('The label `stored in` is shown as 1 word', on)).toBe('unit');
}

function reqPipetrust009A3(): void {
  const kind = (file: string, source: string): EvidenceKind => classifyTestEvidence(file, source);
  expect(kind('__tests__/redeem.test.ts', "import { GenericContainer } from 'testcontainers';")).toBe('integration');
  expect(kind('__tests__/api.test.ts', "import request from 'supertest';")).toBe('integration');
  expect(kind('src/test/java/RedeemTest.java', '@SpringBootTest\nclass RedeemTest {}')).toBe('integration');
  expect(kind('tests/test_redeem.py', '@pytest.mark.integration\ndef test_x(): pass')).toBe('integration');
  expect(kind('tests/integration/redeem.test.ts', 'it("x", () => {})')).toBe('integration');
  expect(kind('__tests__/redeem.integration.test.ts', 'it("x", () => {})')).toBe('integration');
  expect(kind('src/test/java/RedeemIT.java', 'class RedeemIT {}')).toBe('integration');
  // property, e2e and contract signals win
  expect(kind('tests/integration/redeem.test.ts', "import fc from 'fast-check';")).toBe('property');
  expect(kind('tests/integration/e2e/redeem.test.ts', 'it("x", () => {})')).toBe('e2e');
  // nothing says integration
  expect(kind('__tests__/redeem.test.ts', 'it("x", () => {})')).toBe('unit');
  expect(kind('src/test/java/Audit.java', 'class Audit {}')).toBe('unit');
  // a tool named in a comment is not a use of it
  expect(kind('__tests__/redeem.test.ts', "// uses testcontainers in CI\nit('x', () => {})")).toBe('unit');
}

function reqPipetrust009A4(): void {
  expect(evidenceSatisfies('unit', new Set<EvidenceKind>(['integration']))).toBe(true);
  expect(evidenceSatisfies('integration', new Set<EvidenceKind>(['unit']))).toBe(false);
  expect(evidenceSatisfies('property', new Set<EvidenceKind>(['integration']))).toBe(false);
  const link = (file: string) => ({ kind: 'tests', targetFilePath: file }) as unknown as SpecLink;
  const classify = (abs: string): EvidenceKind => (abs.includes('integration') ? 'integration' : 'unit');
  const onlyIntegration = evidenceKindCoverage('10% off 1000 is 900', [link('tests/integration/a.test.ts')], { classify });
  expect([onlyIntegration.requiredKind, onlyIntegration.kindSatisfied]).toEqual(['unit', true]);
  const onlyUnit = evidenceKindCoverage(STORED, [link('tests/a.test.ts')], { classify, deriveIntegration: true });
  expect([onlyUnit.requiredKind, onlyUnit.kindSatisfied]).toEqual(['integration', false]);

  // the readiness plan: derived for a depth spec, unchanged otherwise
  const spec = (depth: string) =>
    [
      '---', 'id: T-DOC', `depth: ${depth}`, 'properties: none — fixture', '---', '<!-- id: T-DOC -->', '# T', '', 'Non-goals: none. Test plan: one test.', '',
      '<!-- id: REQ-T-001 -->', '## A redemption MUST be kept', '',
      '## Intent', '- actor: a customer', '- trigger: checkout', '- outcome: the redemption is kept', '- out of scope: refunds', '',
      '## Rules', '- R1: A redemption of 500 points is kept for 24 hours.', '',
      '## Data', '- points: integer; 500..20000', '',
      '## Examples', '- E1 (R1): given 2000 points; when 500 are redeemed; then 1500 are left', '- E2 (R1): given 30000 points; when 20000 are redeemed; then a redemption of 20001 is refused with `TOO_MANY`', '',
      '## Acceptance', '<!-- id: REQ-T-001.A1 -->', '- A redemption of 500 points is stored in the database and survives a restart (rules: R1)',
      '<!-- id: REQ-T-001.A2 -->', '- A redemption of 20001 points is refused with `TOO_MANY` and 20000 is accepted (rules: R1)', '',
    ].join('\n');
  const planKinds = (depth: string) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'evidence-integration-'));
    tmpDirs.push(dir);
    fs.mkdirSync(path.join(dir, 'specs'));
    fs.writeFileSync(path.join(dir, 'specs', 't.md'), spec(depth));
    return assessReadinessFromFile(dir, 'REQ-T-001').plan.map((p) => p.kind);
  };
  expect(planKinds('full')).toEqual(['integration', 'unit']);
  expect(planKinds('legacy — fixture')).toEqual(['unit', 'unit']);
}

describe('integration is an evidence kind (REQ-PIPETRUST-009)', () => {
  it('REQ-PIPETRUST-009.A1: a declared integration kind is accepted everywhere', reqPipetrust009A1);
  it('REQ-PIPETRUST-009.A2: derived from wording only for depth specs, after property, e2e and contract', reqPipetrust009A2);
  it('REQ-PIPETRUST-009.A3: a test file classifies as integration from its tool, directory or name', reqPipetrust009A3);
  it('REQ-PIPETRUST-009.A4: integration proves a unit requirement, never the reverse; the plan shows the kind', reqPipetrust009A4);
});
