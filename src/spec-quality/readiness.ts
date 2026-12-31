/**
 * Spec readiness gate (PIPETRUST-DOC, REQ-PIPETRUST-004).
 *
 * Implement must not start on a spec that cannot be implemented to a
 * verifiable result. A requirement is READY when its spec file lints without
 * errors, it has at least one acceptance criterion, and no criterion still
 * carries a `[needs review]` marker. A ready requirement also yields an
 * EVIDENCE PLAN — one line per criterion with the evidence kind it requires
 * (REQ-PIPETRUST-001) and a suggested named test function — which the
 * implement workflows hand to their plan and implement steps so "untested"
 * can never be planned in.
 *
 * Pure core (`assessReadiness`) over plain inputs, plus a thin loader
 * (`assessReadinessFromIndex`) that reads them from a SpecShip index.
 */

import * as fs from 'fs';
import * as path from 'path';
import type { Spec, SpecLink } from '../types';
import { lintSpecSource, type LintFinding } from '../spec-lint/lint';
import { requiredEvidenceKind, type EvidenceKind } from './evidence-kind';
import { findSpecFile, requirementBlock, linkBullets } from './postcheck';
import { MarkdownSpecExtractor } from '../extraction/specs/markdown-spec-extractor';
import { propertyPlan, type PropertyPlanLine } from '../properties/plan';
import { requirementWaiver } from '../properties/lint';
import type { PropertyCodeView } from '../properties/code-view';
import { depthDeclaration, requirementDepth } from '../spec-depth/parse';
import { deriveCases, formatCases, formatConfirm, valuesToConfirm, type TestCase, type ValueToConfirm } from '../spec-depth/cases';
import { readWorkState, resolveWorkRoot } from '../guard/work-state';

/** UI source files — same rule the behaviour surface uses for Playwright targets. */
const UI_FILE = /\.(tsx|jsx|vue|svelte|astro)$/i;
const NEEDS_REVIEW = /\[needs review/i;

export interface EvidencePlanLine {
  criterionId: string;
  text: string;
  kind: EvidenceKind;
  /** Suggested named test function — a real symbol `verifies:` can point at. */
  testName: string;
}

export interface ReadinessResult {
  requirementId: string;
  ready: boolean;
  /** Why the requirement is not ready (empty when ready). */
  reasons: string[];
  plan: EvidencePlanLine[];
  /** One line per property, business first (REQ-PROP-009). */
  properties: PropertyPlanLine[];
  /** The waiver's reason when the requirement waives properties (REQ-PROP-009.A4). */
  propertyWaiver?: string;
  /** The cases to test, from the requirement's Examples and Data (REQ-DEPTH-006). */
  cases: TestCase[];
  /** Numbers the spec states and the recorded ticket does not (REQ-DEPTH-014). Never changes `ready`. */
  confirm: ValueToConfirm[];
}

export interface ReadinessInput {
  requirementId: string;
  requirement: Spec | null;
  criteria: Spec[];
  /** The requirement's (and its criteria's) `implements` links. */
  implementsLinks: SpecLink[];
  /** Lint findings for the requirement's spec file. */
  lintFindings: LintFinding[];
  /** The requirement's property nodes (PROP-DOC). */
  properties?: Spec[];
  /** The reason of the waiver covering the requirement, when it waives properties. */
  propertyWaiver?: string | null;
  /** The cases derived from the requirement's depth sections (REQ-DEPTH-006). */
  cases?: TestCase[];
  /** The values the ticket does not state (REQ-DEPTH-014). */
  confirm?: ValueToConfirm[];
  /** The spec declares `depth: full`: integration evidence may be derived (REQ-PIPETRUST-009). */
  depthFull?: boolean;
}

/** Criterion bullet text as stored by the extractor (title, falling back to body). */
function criterionText(c: Spec): string {
  return (c.title && c.title.trim()) || (c.body ?? '').trim();
}

/**
 * Deterministic test-function name for a criterion id:
 * `REQ-PIPETRUST-004.A1` → `reqPipetrust004A1`. Authors are expected to rename
 * it to describe the behaviour; it exists so the plan names a real symbol.
 */
export function suggestedTestName(criterionId: string): string {
  const parts = criterionId.split(/[^A-Za-z0-9]+/).filter(Boolean);
  return parts
    .map((p, i) => {
      const lower = p.toLowerCase();
      return i === 0 ? lower : lower.charAt(0).toUpperCase() + lower.slice(1);
    })
    .join('');
}

export function assessReadiness(input: ReadinessInput): ReadinessResult {
  const { requirementId, requirement, criteria, implementsLinks, lintFindings } = input;
  const reasons: string[] = [];

  if (!requirement) {
    return { requirementId, ready: false, reasons: [`no spec with id ${requirementId}`], plan: [], properties: [], cases: [], confirm: [] };
  }

  const lintErrors = lintFindings.filter((f) => f.severity === 'error');
  for (const f of lintErrors) {
    // The fix travels with the fault, so a gate's fix step can act on it (REQ-DEPTH-015).
    reasons.push(`lint error ${f.code}${f.line ? ` (line ${f.line})` : ''}: ${f.message}${f.hint ? ` Fix: ${f.hint}` : ''}`);
  }
  if (criteria.length === 0) {
    reasons.push(`${requirementId} has no acceptance criteria`);
  }
  for (const c of criteria) {
    if (NEEDS_REVIEW.test(criterionText(c)) || NEEDS_REVIEW.test(c.body ?? '')) {
      reasons.push(`${c.id} still carries [needs review]`);
    }
  }

  const linksUi = implementsLinks.some((l) => UI_FILE.test(l.targetFilePath));
  const linksRoute = implementsLinks.some((l) => l.targetNodeKind === 'route');
  const plan: EvidencePlanLine[] = criteria.map((c) => ({
    criterionId: c.id,
    text: criterionText(c),
    kind: requiredEvidenceKind(criterionText(c), { linksUi, linksRoute, deriveIntegration: input.depthFull === true }),
    testName: suggestedTestName(c.id),
  }));

  const properties = propertyPlan(input.properties ?? []);
  // A ledger that rules out every business signal is a person's call: it joins what approval 1 confirms (REQ-PROP-008.A4).
  const ruledOut: ValueToConfirm[] = input.lintFindings
    .filter((f) => f.code === 'prop_business_ruled_out')
    .map((f) => ({ value: 'no business property', where: f.message.replace(/^\S+ has no business property: /, '').replace(/ Only a person can say.*$/, '') }));
  const result: ReadinessResult = { requirementId, ready: reasons.length === 0, reasons, plan, properties, cases: input.cases ?? [], confirm: [...(input.confirm ?? []), ...ruledOut] };
  if (properties.length === 0 && input.propertyWaiver) result.propertyWaiver = input.propertyWaiver;
  return result;
}

/**
 * The text of the ticket `specship start` recorded, when the work state is
 * about this requirement (or names none yet). Null when there is none.
 */
export function recordedTicketText(projectRoot: string, requirementId: string): string | null {
  try {
    const state = readWorkState(resolveWorkRoot(projectRoot));
    if (!state.ticket) return null;
    if (state.requirement && state.requirement !== requirementId) return null;
    const text = [state.ticket.key, state.ticket.summary, state.ticket.text].filter(Boolean).join('\n').trim();
    return text || null;
  } catch {
    return null;
  }
}

/** Human / prompt-facing rendering. The READY marker is the machine contract. */
export function formatEvidencePlan(result: ReadinessResult): string {
  const lines: string[] = [];
  if (result.ready) {
    lines.push(`READY=yes ${result.requirementId}`);
    lines.push('Evidence plan (criterion → required evidence kind → suggested test function):');
    for (const p of result.plan) {
      lines.push(`- ${p.criterionId} → ${p.kind} → ${p.testName}  — ${p.text}`);
    }
    lines.push(
      'Write each test as a NAMED function passed to it(), put the criterion id in the it() title, ' +
        'and list it under the requirement\'s `verifies:` block.',
    );
    if (result.properties.length > 0) {
      lines.push('Property plan (property → kind → framework → suggested test → generator; business first):');
      for (const p of result.properties) {
        lines.push(
          `- ${p.propertyId}${p.business ? ' [business]' : ''} → ${p.kind} → ${p.framework} → ${p.testName} → ${p.generator}  — ${p.statement} (target ${p.target})`,
        );
      }
    } else if (result.propertyWaiver) {
      lines.push(`Properties: none — waived: ${result.propertyWaiver}`);
    }
    lines.push(...formatCases(result.cases));
  } else {
    lines.push(`READY=no ${result.requirementId}`);
    for (const r of result.reasons) lines.push(`- ${r}`);
  }
  lines.push(...formatConfirm(result.confirm));
  return lines.join('\n');
}

/** Structural slice of SpecQueries the loader reads. */
export interface ReadinessSpecQueries {
  getSpecById(id: string): Spec | null;
  getSpecsByParent(parentId: string): Spec[];
  getLinksBySpec(specId: string): SpecLink[];
}

/** Load the inputs for `assessReadiness` from an index and the spec file on disk. */
export function assessReadinessFromIndex(
  sq: ReadinessSpecQueries,
  projectRoot: string,
  requirementId: string,
  codeView: PropertyCodeView | null = null,
): ReadinessResult {
  const requirement = sq.getSpecById(requirementId);
  if (!requirement) {
    return assessReadiness({ requirementId, requirement: null, criteria: [], implementsLinks: [], lintFindings: [] });
  }
  const children = sq.getSpecsByParent(requirementId);
  const criteria = children.filter((s) => s.kind === 'acceptance');
  const properties = children.filter((s) => s.kind === 'property');
  const implementsLinks = [requirementId, ...criteria.map((c) => c.id)]
    .flatMap((id) => sq.getLinksBySpec(id))
    .filter((l) => l.kind === 'implements');
  let lintFindings: LintFinding[] = [];
  let propertyWaiver: string | null = null;
  let cases: TestCase[] = [];
  let confirm: ValueToConfirm[] = [];
  let depthFull = false;
  const abs = path.isAbsolute(requirement.sourcePath)
    ? requirement.sourcePath
    : path.join(projectRoot, requirement.sourcePath);
  try {
    const source = fs.readFileSync(abs, 'utf-8');
    lintFindings = lintSpecSource(requirement.sourcePath, source, { projectRoot, codeView });
    const parsed = new MarkdownSpecExtractor(requirement.sourcePath, source).extract();
    propertyWaiver = requirementWaiver(parsed, source, requirementId)?.reason || null;
    const depth = requirementDepth(parsed, source, requirementId);
    depthFull = depthDeclaration(source).kind === 'full';
    cases = deriveCases(requirementId, depth);
    confirm = valuesToConfirm(depth, recordedTicketText(projectRoot, requirementId));
  } catch (err) {
    lintFindings = [
      {
        code: 'lint_unreadable_file',
        severity: 'error',
        filePath: requirement.sourcePath,
        message: `Could not read: ${err instanceof Error ? err.message : String(err)}`,
      },
    ];
  }
  // Only findings about THIS requirement (or file-level ones) gate it — a
  // sibling requirement's lint error must not block an unrelated implement.
  const ownIds = new Set([requirementId, ...criteria.map((c) => c.id), ...properties.map((p) => p.id)]);
  lintFindings = lintFindings.filter((f) => !f.specId || ownIds.has(f.specId));
  return assessReadiness({ requirementId, requirement, criteria, implementsLinks, lintFindings, properties, propertyWaiver, cases, confirm, depthFull });
}

const ID_MARKER = /^<!--\s*id:\s*([A-Za-z0-9._-]+)\s*-->\s*$/;

/** Acceptance bullets (id → text) read straight from a requirement block. */
export function criteriaFromBlock(block: string, requirementId: string): Array<{ id: string; text: string }> {
  const lines = block.split(/\r?\n/);
  const out: Array<{ id: string; text: string }> = [];
  for (let i = 0; i < lines.length; i++) {
    const m = (lines[i] ?? '').match(ID_MARKER);
    if (!m || !m[1]!.startsWith(`${requirementId}.A`)) continue;
    const text: string[] = [];
    for (let j = i + 1; j < lines.length; j++) {
      const line = lines[j] ?? '';
      if (ID_MARKER.test(line) || /^#{1,6}\s/.test(line) || (line.trim() === '' && text.length > 0)) break;
      if (line.trim() === '') continue;
      text.push(line.replace(/^\s*-\s+/, '').trim());
    }
    out.push({ id: m[1]!, text: text.join(' ') });
  }
  return out;
}

/**
 * File-based readiness: works without a SpecShip index (a workflow worktree
 * has none — and a CLI with no project index must never walk up to $HOME).
 * UI linkage comes from the `implementations:` bullets' file extensions;
 * route linkage needs the index, so it is only known when `routeTargets`
 * is supplied by an index-backed caller.
 */
export function assessReadinessFromFile(
  projectRoot: string,
  requirementId: string,
  routeTargets: Set<string> = new Set(),
  codeView: PropertyCodeView | null = null,
): ReadinessResult {
  const specFile = findSpecFile(projectRoot, requirementId);
  const source = specFile ? fs.readFileSync(specFile, 'utf-8') : null;
  const block = source ? requirementBlock(source, requirementId) : null;
  if (!specFile || !source || !block) {
    return assessReadiness({ requirementId, requirement: null, criteria: [], implementsLinks: [], lintFindings: [] });
  }
  const rel = path.relative(projectRoot, specFile);
  const now = Date.now();
  const asSpec = (id: string, title: string, kind: Spec['kind']): Spec => ({
    id, kind, title, body: title, format: 'markdown', sourcePath: rel, contentHash: '', createdAt: now, updatedAt: now,
  });
  const criteria = criteriaFromBlock(block, requirementId).map((c) => asSpec(c.id, c.text, 'acceptance'));
  const implementsLinks = linkBullets(block, 'implementations').map((b) => {
    const idx = b.lastIndexOf(':');
    const file = idx > 0 ? b.slice(0, idx) : b;
    const symbol = idx > 0 ? b.slice(idx + 1) : '';
    return {
      targetFilePath: file,
      targetQualifiedName: symbol,
      targetNodeKind: routeTargets.has(`${file}:${symbol}`) ? 'route' : 'function',
      kind: 'implements',
    } as unknown as SpecLink;
  });
  const parsed = new MarkdownSpecExtractor(rel, source).extract();
  const properties = parsed.specs.filter((s) => s.kind === 'property' && s.parentId === requirementId);
  const ownIds = new Set([requirementId, ...criteria.map((c) => c.id), ...properties.map((p) => p.id)]);
  const lintFindings = lintSpecSource(rel, source, { projectRoot, codeView }).filter((f) => !f.specId || ownIds.has(f.specId));
  return assessReadiness({
    requirementId,
    requirement: asSpec(requirementId, requirementId, 'requirement'),
    criteria,
    implementsLinks,
    lintFindings,
    properties,
    propertyWaiver: requirementWaiver(parsed, source, requirementId)?.reason || null,
    cases: deriveCases(requirementId, requirementDepth(parsed, source, requirementId)),
    confirm: valuesToConfirm(requirementDepth(parsed, source, requirementId), recordedTicketText(projectRoot, requirementId)),
    depthFull: depthDeclaration(source).kind === 'full',
  });
}

