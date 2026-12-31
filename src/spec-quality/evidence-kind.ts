/**
 * Evidence kinds (PIPETRUST-DOC, REQ-PIPETRUST-001 / REQ-PIPETRUST-002).
 *
 * Coverage used to count "a test" without asking what kind. Every acceptance
 * criterion now resolves to exactly one REQUIRED kind of evidence, and every
 * test file classifies to the kind it actually PROVIDES — both
 * deterministically, so coverage can compare the two.
 *
 * - required: an inline `(evidence: <kind>)` tag wins; otherwise derived from
 *   the criterion's shape (invariant phrasing → property) and the
 *   requirement's direct links (UI → e2e, route → contract), else unit.
 * - present: read from the test file alone — library imports and path
 *   segments. Never throws; anything unreadable is `unit`.
 */

import * as fs from 'fs';
import { classifyCriterionShape } from '../behaviour/behaviour-surface';

export type EvidenceKind = 'unit' | 'property' | 'integration' | 'e2e' | 'contract';

/** The five kinds, in the order reports list them (`integration` added by REQ-PIPETRUST-009). */
export const EVIDENCE_KINDS: readonly EvidenceKind[] = ['unit', 'property', 'integration', 'e2e', 'contract'];

/** `(evidence: <kind>)` — case-insensitive; the kind is any non-`)` run. */
const EVIDENCE_TAG = /\(\s*evidence\s*:\s*([^)]*?)\s*\)/i;

/**
 * Drop inline code spans and fenced blocks first: a spec that DOCUMENTS the
 * tag syntax writes `` `(evidence: <kind>)` `` in backticks and is not itself
 * declaring a kind (same convention as the lint's `[needs review]` scan).
 */
function stripCode(text: string): string {
  return text.replace(/```[\s\S]*?```/g, ' ').replace(/`[^`]*`/g, ' ');
}

function isEvidenceKind(s: string): s is EvidenceKind {
  return (EVIDENCE_KINDS as readonly string[]).includes(s);
}

/**
 * Read an inline `(evidence: <kind>)` tag from an acceptance bullet
 * (REQ-PIPETRUST-001.A1). No tag → `{}`; a known kind → `{ kind }`; an
 * unknown kind → `{ invalid: <what was written> }` (a lint error, A3).
 */
export function parseDeclaredEvidenceKind(text: string): { kind?: EvidenceKind; invalid?: string } {
  const m = stripCode(text ?? '').match(EVIDENCE_TAG);
  if (!m) return {};
  const raw = (m[1] ?? '').trim();
  const norm = raw.toLowerCase();
  return isEvidenceKind(norm) ? { kind: norm } : { invalid: raw };
}

export interface EvidenceKindContext {
  /** The requirement is directly linked (implements) to UI code. */
  linksUi?: boolean;
  /** The requirement is directly linked (implements) to a `route` node. */
  linksRoute?: boolean;
  /**
   * Derive `integration` from the criterion's wording (REQ-PIPETRUST-009). Set
   * only for a spec that declares `depth: full`, so no existing spec's required
   * kinds change.
   */
  deriveIntegration?: boolean;
}

/** A criterion that speaks of a real collaborator: storage, a queue, another service, a file. */
const INTEGRATION_WORDING =
  /\b(database|persist(ed|s|ence)?|(is|are|be) stored|stored in|saved (to|in)|written to (the )?(database|disk|file|table|queue|log)|a row in|message queue|(a|the) queue|(a|the) topic|(is|are) published|published to|(is|are) emitted|outbox|another service|downstream service|upstream service|https? (call|request)|over https?|calls the [\w -]{1,40}(service|api)|file system|on disk|survives a restart|(is|are) rolled back|(is|are) committed)\b/i;

/** True when evidence of kind `present` proves a criterion that requires `required`. A stronger test proves `unit`. */
export function evidenceSatisfies(required: EvidenceKind, present: ReadonlySet<EvidenceKind>): boolean {
  if (present.has(required)) return true;
  return required === 'unit' && present.has('integration');
}

/**
 * The single evidence kind a criterion requires (REQ-PIPETRUST-001.A1/.A2).
 * Precedence: declared tag → invariant phrasing (property) → UI link (e2e) →
 * route link (contract) → unit. An invalid declared kind falls through to the
 * derived kind — the lint reports it; resolution never fails.
 */
export function requiredEvidenceKind(criterionText: string, ctx: EvidenceKindContext = {}): EvidenceKind {
  const declared = parseDeclaredEvidenceKind(criterionText).kind;
  if (declared) return declared;
  if (classifyCriterionShape(criterionText ?? '') === 'invariant') return 'property';
  if (ctx.linksUi) return 'e2e';
  if (ctx.linksRoute) return 'contract';
  if (ctx.deriveIntegration && INTEGRATION_WORDING.test(stripCode(criterionText ?? ''))) return 'integration';
  return 'unit';
}

/** Property-testing library use: fast-check, Hypothesis, jqwik, proptest, QuickCheck. */
const PROPERTY_SOURCE = [
  /['"]fast-check['"]/,
  /\bfc\.(assert|property|asyncProperty)\s*\(/,
  /@given\s*\(/,
  /\bfrom\s+hypothesis\b|\bimport\s+hypothesis\b/,
  /\bnet\.jqwik\b|@Property\b/,
  /\bproptest!?\b/,
  /\bquickcheck\b/i,
];

/** Browser e2e frameworks. */
const E2E_SOURCE = [/['"]@playwright\/test['"]/, /['"]cypress['"]/, /\bcy\.(visit|get|request)\s*\(/];

/** Contract / API-schema testing tools. */
const CONTRACT_SOURCE = [
  // Case-sensitive: the package and CLI are lowercase in real use, and an
  // upper-case identifier (a constant named SCHEMATHESIS) is not a use.
  /\bschemathesis\b/,
  /@pact-foundation\//,
  /\b(from|import)\s+pact\b/,
  /\bnew\s+Pact(V\d)?\s*\(/,
  /\bau\.com\.dius\.pact\b/,
];

/** Integration test tools: a real collaborator started or driven by the test. */
const INTEGRATION_SOURCE = [
  /['"]testcontainers['"]|\borg\.testcontainers\b|@Testcontainers\b|\bfrom\s+testcontainers\b|\bimport\s+testcontainers\b/,
  /['"]supertest['"]/,
  /@SpringBootTest\b|@DataJpaTest\b|@WebMvcTest\b/,
  /\bpytest\.mark\.integration\b/,
];

/**
 * Remove block comments, `//` line comments and `#` line comments (Python /
 * shell test files). Deliberately simple: a `//` inside a string literal also
 * ends the line's code, which can only make classification more conservative.
 */
export function stripComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .map((line) => line.replace(/(^|\s)\/\/.*$/, '$1').replace(/^\s*#(?!!).*$/, ''))
    .join('\n');
}

function pathSegments(filePath: string): string[] {
  return filePath
    .replace(/\\/g, '/')
    .split('/')
    .map((s) => s.toLowerCase());
}

/**
 * Classify a test file by the kind of evidence it provides
 * (REQ-PIPETRUST-002.A1). Source signals are checked before path signals, and
 * property before e2e before contract. `source` is read from `filePath` when
 * omitted; a missing or unreadable file classifies as `unit` (A2) — this
 * function never throws.
 */
export function classifyTestEvidence(filePath: string, source?: string): EvidenceKind {
  let text = source;
  if (text === undefined) {
    try {
      text = fs.readFileSync(filePath, 'utf-8');
    } catch {
      text = '';
    }
  }
  // A tool named in prose (a doc comment explaining the classifier, say) is
  // not a use of it — match against code with comments removed.
  text = stripComments(text);
  try {
    if (PROPERTY_SOURCE.some((re) => re.test(text!))) return 'property';
    if (E2E_SOURCE.some((re) => re.test(text!))) return 'e2e';
    if (CONTRACT_SOURCE.some((re) => re.test(text!))) return 'contract';
    const segs = pathSegments(filePath ?? '');
    const dirs = segs.slice(0, -1);
    const base = segs[segs.length - 1] ?? '';
    if (dirs.includes('e2e') || /(^|[.\-_])e2e([.\-_]|$)/.test(base)) return 'e2e';
    if (dirs.includes('contract') || dirs.includes('contracts')) return 'contract';
    // Integration (REQ-PIPETRUST-009): a tool, a directory, or the file's name.
    if (INTEGRATION_SOURCE.some((re) => re.test(text!))) return 'integration';
    if (dirs.includes('integration') || dirs.includes('it')) return 'integration';
    const name = (filePath ?? '').replace(/\\/g, '/').split('/').pop() ?? '';
    if (/(^|[.\-_])integration([.\-_]|$)/.test(base) || /[a-z0-9]IT\.java$/.test(name)) return 'integration';
  } catch {
    // fall through — classification is advisory, never fatal
  }
  return 'unit';
}
