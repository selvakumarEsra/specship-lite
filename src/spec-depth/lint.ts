/**
 * The depth lint (DEPTH-DOC, REQ-DEPTH-002 / 003 / 004).
 *
 * A spec that declares `depth: full` must state, per requirement, the intent,
 * the business rules, the inputs with their domains and worked examples; rules,
 * criteria and examples must trace to each other; and nothing may hide behind a
 * vague word. Every finding carries a `hint` (how to fix it) and, when the fix
 * needs information only a person has, the `question` to ask — a smaller model
 * follows a finding that carries its own fix far more reliably than a rubric.
 *
 * Pure: a function of the extraction result and the source text.
 *
 * | Rule | Fails when | Severity |
 * | --- | --- | --- |
 * | depth_declaration_invalid | `depth` is not `full` or `legacy — <reason>` | error |
 * | spec_depth_undeclared | a spec with requirements has no `depth` key | warning |
 * | depth_intent_missing | actor, trigger, outcome or out of scope is missing | error |
 * | depth_rules_missing | the requirement has no rule | error |
 * | depth_data_missing | no data bullet and no `- none — <reason>` | error |
 * | depth_data_unbounded | a typed field states no domain | error |
 * | depth_examples_missing | fewer than 2 examples | error |
 * | depth_example_malformed | no rule in brackets, or no given / when / then | error |
 * | depth_rule_uncovered | a rule no criterion cites | error |
 * | depth_criterion_unanchored | a criterion cites no rule | error |
 * | depth_unknown_rule | a criterion or example cites an undeclared rule | error |
 * | depth_vague_wording | a rule, criterion or example uses a vague word | error |
 * | depth_boundary_uncovered | a range bound appears in no criterion or example | error |
 * | depth_no_failure_case | data fields, and no refusal or failure anywhere | error |
 * | depth_open_marker | a rule, data bullet, example or criterion still carries an open marker or an unfilled `<…>` slot | error |
 * | depth_example_no_value | an example names no concrete value | error |
 * | depth_criterion_no_value | a criterion names no concrete value | error |
 * | depth_rule_no_property | a rule no property reaches and no `examples only:` line names | error |
 * | depth_examples_only_invalid | an `examples only:` line with no real reason | error |
 * | depth_precedence_unstated | two or more refusal codes and no rule says which wins | error |
 * | depth_code_unmapped | a refusal code with no rule of its own | error |
 * | depth_criterion_bundled | a criterion that checks two or more refusals | error |
 * | depth_property_input_undeclared | a property input with a range names no data field | warning |
 */

import * as fs from 'fs';
import * as path from 'path';
import type { Spec } from '../types';
import type { SpecExtractionResult } from '../extraction/specs/types';
import { propertyFieldsOf } from '../properties/parse';

export { PRECEDENCE, refusalCodes } from './parse';
import {
  INTENT_KEYS,
  citedRules,
  depthDeclaration,
  numbersIn,
  rangesOf,
  enumValues,
  PRECEDENCE,
  propertyProvesRule,
  reasonIsEmpty,
  refusalCodes,
  requirementDepth,
  ruleValues,
  toNumber,
  withoutRulesTag,
  type DataField,
  type DepthDeclaration,
  type DepthSections,
} from './parse';

export interface DepthFinding {
  code: string;
  severity: 'error' | 'warning';
  line?: number;
  specId?: string;
  message: string;
  /** How to fix the finding. */
  hint: string;
  /** What to ask the developer, when the fix needs information the spec does not hold. */
  question?: string;
}

/** The words REQ-DEPTH-003 refuses in a rule, a criterion or an example. */
export function vagueWords(): string[] {
  return [
    'appropriate', 'appropriately', 'proper', 'properly', 'correct', 'correctly', 'graceful', 'gracefully',
    'as needed', 'as required', 'as expected', 'if necessary', 'etc', 'and so on', 'user-friendly', 'intuitive',
    'fast', 'quick', 'quickly', 'efficient', 'efficiently', 'robust', 'seamless', 'seamlessly', 'reasonable',
    'sensible', 'suitable', 'adequate', 'flexible', 'handle', 'handles', 'support', 'supports', 'manage',
    'manages', 'various', 'several', 'tbd',
  ];
}

const VAGUE = new RegExp(
  `(?<![\\w-])(${vagueWords()
    .slice()
    .sort((a, b) => b.length - a.length)
    .map((w) => w.replace(/[-]/g, '\\-').replace(/\s+/g, '\\s+'))
    .join('|')})(?![\\w-])`,
  'i',
);

const FAILURE =
  /reject|refus|invalid|malformed|\berror|\bfail|denied|declin|not allowed|must not|cannot|can't|throws?\b|exceed|missing|unauthori[sz]ed|forbidden|blocked|not accepted|is not\b|no longer/i;

/** A point the author parked instead of answering. */
const OPEN_MARKER =
  /\[\s*needs\s+(review|user\s+confirmation|confirmation)[^\]]*\]|\bTODO\b|\bTBC\b|\bQUESTION\s*:|<\s*OPEN\b[^>]*>|<\s*(…|\.\.\.)\s*>|<[a-z][^<>\n]{2,80}>|\bopen questions?\b|\bnot (yet )?(specified|defined|decided|agreed)\b|\bunspecified\b|\bpending (\w+ ){0,3}(questions?|confirmation|answers?|decision|clarification)\b|\bto be (confirmed|decided|defined|determined|specified|agreed)\b|\bto confirm with\b/i;

/** A stated lower limit: `min 0`, `>= 10.00`, `at least 1`, `non-empty`. */
const LOWER_BOUND = /\bmin(imum)?\b[^;]*\d|>=?\s*-?\d|\bat least\b[^;]*\d|\bnon-?empty\b|\bnon-?negative\b|\bpositive\b/i;
/** "upper bound unspecified by the ticket", "no maximum is specified", "format and max length not specified". */
const NO_UPPER_LIMIT =
  /\b(no\s+)?(upper\s+(bound|limit)|maximum|max(imum)?\s+length|max|format(\s+and\s+max(imum)?\s+length)?)\b[^;)]{0,40}\b(unspecified|not\s+(yet\s+)?specified|is\s+specified)\b[^;)]*/gi;

/** A concrete value a test can assert: a digit, or a quoted or backticked literal. */
function hasConcreteValue(text: string): boolean {
  const noIds = text.replace(/\b[A-Z][A-Z0-9]*(?:-[A-Z0-9]+)+(?:\.[AEPR]\d+)?\b/g, ' ').replace(/\b[AEPR]\d+\b/g, ' ');
  return /\d/.test(noIds) || /`[^`]+`|"[^"]+"|'[^']+'|“[^”]+”/.test(text) || /\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+\b/.test(text);
}

const BOUNDED_BY_TYPE: Record<string, (f: DataField) => boolean> = {
  integer: numericBounded,
  decimal: numericBounded,
  number: numericBounded,
  string: textBounded,
  text: textBounded,
  enum: (f) => enumValues(f).length >= 2,
  date: dateBounded,
  datetime: dateBounded,
  list: (f) => rangesOf(f).length > 0 || /\b(min|max|at most|at least|up to)\b/i.test(f.domain),
};

function numericBounded(f: DataField): boolean {
  return rangesOf(f).length > 0 || /\b(min|max|minimum|maximum|at most|at least)\b[^;]*\d/i.test(f.domain) || /[<>]=?\s*-?\d/.test(f.domain);
}
function textBounded(f: DataField): boolean {
  return /\b(length|chars?|characters?|pattern|format|one of|matches|regex)\b/i.test(f.domain) || rangesOf(f).length > 0 || f.domain.includes('|');
}
function dateBounded(f: DataField): boolean {
  return /\.\.|\b(format|iso|past|future|before|after|within|not later|not earlier|today)\b/i.test(f.domain);
}

function stripCode(text: string): string {
  return text.replace(/```[\s\S]*?```/g, ' ').replace(/`[^`]*`/g, ' ');
}

function criterionText(c: Spec): string {
  return ((c.body && c.body.trim()) || c.title || '').trim();
}

/** The 11 checks of one requirement, true when it passes (REQ-DEPTH-004). */
export interface RequirementDepthChecks {
  requirementId: string;
  checks: Record<string, boolean>;
}

export const DEPTH_CHECKS = [
  'intent', 'rules', 'data', 'data_bounded', 'examples', 'examples_well_formed',
  'rules_covered', 'criteria_anchored', 'concrete_wording', 'boundaries_covered', 'failure_case',
] as const;

/** Input clauses about the test itself, not about a business input. */
const TEST_PARAMETER = /\b(repeats?|sequences?|runs?|steps?|calls?|sends?|times|commands?|permutations?|iterations?|attempts?)\b/i;
const norm = (s: string): string => s.toLowerCase().replace(/[^a-z]/g, '');

/** True when the project's `specship.config.json` sets `spec.depth` to `required` (REQ-DEPTH-011). */
export function depthRequired(projectRoot: string | undefined): boolean {
  if (!projectRoot) return false;
  try {
    const cfg = JSON.parse(fs.readFileSync(path.join(projectRoot, 'specship.config.json'), 'utf-8')) as { spec?: { depth?: unknown } };
    return cfg?.spec?.depth === 'required';
  } catch {
    return false;
  }
}

/** What the depth check needs to know about a requirement's properties (REQ-DEPTH-008). */
export interface PropertyCoverage {
  /** The requirement's property nodes. */
  properties: Spec[];
  /** True when the requirement waives properties with a reason. */
  waived: boolean;
}

interface RequirementReport {
  findings: DepthFinding[];
  checks: RequirementDepthChecks;
}

function checkRequirement(req: Spec, criteria: Spec[], d: DepthSections, coverage: PropertyCoverage = { properties: [], waived: false }): RequirementReport {
  const findings: DepthFinding[] = [];
  const add = (f: Omit<DepthFinding, 'specId'> & { specId?: string }) => findings.push({ specId: req.id, ...f });
  const id = req.id;
  const line = req.startLine;

  // 1. Intent.
  const missingKeys = INTENT_KEYS.filter((k) => !d.intent.get(k));
  if (missingKeys.length > 0) {
    add({
      code: 'depth_intent_missing',
      severity: 'error',
      line,
      message: `${id} does not state its intent: missing ${missingKeys.join(', ')}.`,
      hint: `Add a \`## Intent\` section under ${id} with one bullet per key: \`- actor: …\`, \`- trigger: …\`, \`- outcome: …\`, \`- out of scope: …\`.`,
      question: `For ${id}: who uses this (actor), what starts it (trigger), what must be true afterwards (outcome), and what is the nearest thing it must NOT do (out of scope)?`,
    });
  }

  // 2. Rules.
  if (d.rules.length === 0) {
    add({
      code: 'depth_rules_missing',
      severity: 'error',
      line,
      message: `${id} states no business rule.`,
      hint: `Add a \`## Rules\` section under ${id}. One rule per bullet, numbered \`- R1: …\`, each with its concrete values (limits, amounts, states, who may do it).`,
      question: `For ${id}: what are the business rules? List every limit, calculation, condition and permission, with the exact numbers.`,
    });
  }

  // 3. Data. A waiver whose reason is itself an open question waives nothing.
  const waiverOpen = d.dataWaiver !== null && OPEN_MARKER.test(d.dataWaiver);
  const dataStated = d.fields.length > 0 || (d.dataWaiver !== null && !waiverOpen);
  if (!dataStated) {
    add({
      code: 'depth_data_missing',
      severity: 'error',
      line,
      message: waiverOpen
        ? `${id} waives its inputs with a reason that is itself an open question ("${d.dataWaiver!.slice(0, 80)}").`
        : `${id} does not state its inputs.`,
      hint: `Add a \`## Data\` section under ${id}. One input per bullet: \`- <name>: <type>; <domain>; <notes>\`, for example \`- amount: decimal; 0.01..50000.00; 2 dp; EUR\`. If it takes no input, write \`- none — <reason>\`.`,
      question: `For ${id}: What inputs does this take, and what are the smallest and largest allowed values of each?`,
    });
  }

  // 4. Every typed field has a domain.
  let unbounded = 0;
  for (const f of d.fields) {
    const bounded = BOUNDED_BY_TYPE[f.type];
    if (!bounded || bounded(f)) continue;
    unbounded++;
    const want =
      f.type === 'enum'
        ? 'its allowed values, as `a | b | c`'
        : f.type === 'string' || f.type === 'text'
          ? 'its length, as `length 1..140`, or its format'
          : f.type === 'date' || f.type === 'datetime'
            ? 'its earliest and latest allowed value, or its format'
            : f.type === 'list'
              ? 'how many items it may hold, as `0..20 items`'
              : 'its smallest and largest allowed value, as `min..max`; when the business sets no upper limit write `min 0` (never invent a maximum)';
    add({
      code: 'depth_data_unbounded',
      severity: 'error',
      line: f.line,
      message: `${id}: data field \`${f.name}\` (${f.type}) states no domain.`,
      hint: `After the type of \`${f.name}\`, add ${want}. Do not guess a limit: ask.`,
      question: `For ${id}: what are the allowed values of \`${f.name}\` — ${want.replace(/`/g, '')}?`,
    });
  }

  // 5. Examples.
  if (d.examples.length < 2) {
    add({
      code: 'depth_examples_missing',
      severity: 'error',
      line,
      message: `${id} has ${d.examples.length} worked example(s); it needs at least 2.`,
      hint: `Add a \`## Examples\` section under ${id} with at least 2 bullets: \`- E1 (R1): given <start state with values>; when <action with values>; then <result with values>\`. Make one of them a refusal.`,
      question: `For ${id}: give one worked example that succeeds and one that is refused, each with real values (what goes in, what comes out).`,
    });
  }

  // 6. Examples are well formed.
  let badExamples = 0;
  for (const e of d.examples) {
    if (!e.malformed) continue;
    badExamples++;
    add({
      code: 'depth_example_malformed',
      severity: 'error',
      line: e.line,
      message: `${id}: example ${e.id} does not name its rule, or lacks one of given / when / then.`,
      hint: 'Write it as `- E1 (R1): given <…>; when <…>; then <…>`, with the rule it shows in brackets.',
    });
  }

  // 6b. An example with no concrete value shows nothing a test can assert.
  let emptyExamples = 0;
  for (const e of d.examples) {
    if (e.malformed || hasConcreteValue(e.text)) continue;
    emptyExamples++;
    add({
      code: 'depth_example_no_value',
      severity: 'error',
      line: e.line,
      message: `${id}: example ${e.id} names no concrete value (no number, no quoted or backticked value).`,
      hint: 'Write the example with real values: what goes in and what comes out, for instance "given a stock of 100; when 1 is taken; then the stock is 99".',
      question: `For ${id}: give example ${e.id} with real values — the starting state, the input, and the exact result.`,
    });
  }

  // 7 + 8. Traceability.
  const declared = new Set(d.rules.map((r) => r.id));
  const citedByCriteria = new Set<string>();
  let unanchored = 0;
  let unknown = 0;
  for (const c of criteria) {
    const cited = citedRules(criterionText(c));
    if (cited.length === 0) {
      unanchored++;
      add({
        code: 'depth_criterion_unanchored',
        severity: 'error',
        line: c.startLine,
        specId: c.id,
        message: `${c.id} cites no rule.`,
        hint: `End the criterion with the rules it checks, for example \`(rules: R1)\`. If it checks something no rule states, add that rule to \`## Rules\` first.`,
      });
    }
    for (const r of cited) {
      if (declared.has(r)) citedByCriteria.add(r);
      else {
        unknown++;
        add({
          code: 'depth_unknown_rule',
          severity: 'error',
          line: c.startLine,
          specId: c.id,
          message: `${c.id} cites ${r}, which ${id} does not declare.`,
          hint: `Cite a rule that exists (${[...declared].join(', ') || 'none declared yet'}), or add \`- ${r}: …\` to \`## Rules\`.`,
        });
      }
    }
  }
  for (const e of d.examples) {
    for (const r of e.rules) {
      if (declared.has(r)) continue;
      unknown++;
      add({
        code: 'depth_unknown_rule',
        severity: 'error',
        line: e.line,
        message: `${id}: example ${e.id} cites ${r}, which the requirement does not declare.`,
        hint: `Cite a rule that exists (${[...declared].join(', ') || 'none declared yet'}), or add \`- ${r}: …\` to \`## Rules\`.`,
      });
    }
  }
  let uncovered = 0;
  for (const r of d.rules) {
    if (citedByCriteria.has(r.id)) continue;
    uncovered++;
    add({
      code: 'depth_rule_uncovered',
      severity: 'error',
      line: r.line,
      message: `${id}: rule ${r.id} is checked by no acceptance criterion.`,
      hint: `Add an acceptance criterion that checks ${r.id} with concrete values and ends \`(rules: ${r.id})\`, or add ${r.id} to the tag of a criterion that already checks it.`,
    });
  }

  // 9. Vague wording.
  let vague = 0;
  const scan = (what: string, text: string, at: number | undefined, specId?: string) => {
    const m = stripCode(text).match(VAGUE);
    if (!m) return;
    vague++;
    add({
      code: 'depth_vague_wording',
      severity: 'error',
      line: at,
      ...(specId ? { specId } : {}),
      message: `${what} uses the vague word "${m[1]!.toLowerCase()}".`,
      hint: `Replace "${m[1]!.toLowerCase()}" with what a test can check: the exact value, limit, message or state. If you do not know it, ask.`,
    });
  };
  for (const r of d.rules) scan(`${id}: rule ${r.id}`, r.text, r.line);
  for (const c of criteria) scan(c.id, withoutRulesTag(criterionText(c)), c.startLine, c.id);
  for (const e of d.examples) scan(`${id}: example ${e.id}`, e.text, e.line);

  // 9b. An open marker in a rule, a data bullet or an example: the point is
  //     still a question, so nothing can test it. (A marker in a criterion is
  //     already `spec_needs_review_marker`.)
  let open = 0;
  const marker = (what: string, text: string, at: number, specId?: string, extraHint = '') => {
    if (!OPEN_MARKER.test(stripCode(text))) return;
    open++;
    add({
      code: 'depth_open_marker',
      severity: 'error',
      line: at,
      ...(specId ? { specId } : {}),
      message: `${what} still carries an open marker.`,
      hint: 'Remove the marker or the unfilled `<…>` slot: ask the developer the open point and write the answer in. An unanswered point cannot be tested. (Angle brackets that are literal text go in backticks.)' + extraHint,
      question: `For ${id}: ${what.replace(`${id}: `, '')} is still open — "${stripCode(text).replace(/\s+/g, ' ').trim().slice(0, 140)}". What is the answer?`,
    });
  };
  for (const r of d.rules) marker(`${id}: rule ${r.id}`, r.text, r.line);
  // A field with a stated lower limit may say that no upper limit (or no
  // format) is specified: that is the honest answer, not an open point.
  for (const f of d.fields) {
    const text = LOWER_BOUND.test(f.domain) || (BOUNDED_BY_TYPE[f.type]?.(f) ?? false) ? f.raw.replace(NO_UPPER_LIMIT, ' ') : f.raw;
    marker(`${id}: data field \`${f.name}\``, text, f.line, undefined, ' If the business sets no upper limit, write `min 0` and no maximum.');
  }
  for (const e of d.examples) marker(`${id}: example ${e.id}`, e.text, e.line);
  for (const c of criteria) marker(c.id, withoutRulesTag(criterionText(c)), c.startLine ?? 0, c.id);

  // 10. Boundaries.
  const evidenceText = [...criteria.map((c) => criterionText(c)), ...d.examples.map((e) => e.text)].join('\n');
  const present = numbersIn(evidenceText);
  const has = (literal: string) => present.includes(toNumber(literal));
  let boundaryGaps = 0;
  for (const f of d.fields) {
    for (const range of rangesOf(f)) {
      for (const [which, literal] of [['lowest', range.min], ['highest', range.max]] as const) {
        if (has(literal)) continue;
        boundaryGaps++;
        add({
          code: 'depth_boundary_uncovered',
          severity: 'error',
          line: f.line,
          message: `${id}: the ${which} allowed value of \`${f.name}\` (${literal}) appears in no criterion and no example.`,
          hint: `Add an example or a criterion that uses \`${f.name}\` = ${literal}, and say what happens just ${which === 'lowest' ? 'below' : 'above'} it.`,
        });
      }
    }
  }

  // 11. A failure case.
  const failureStated = FAILURE.test(evidenceText);
  if (d.fields.length > 0 && !failureStated) {
    add({
      code: 'depth_no_failure_case',
      severity: 'error',
      line,
      message: `${id} takes inputs but no criterion or example says what is refused.`,
      hint: 'Add a criterion and an example for an input outside its domain: name the value and the exact refusal (error code, message or state).',
      question: `For ${id}: what must happen when an input is outside its allowed values — which error, message or state?`,
    });
  }

  // 12. Precedence (REQ-DEPTH-010): two refusal codes and no word on which wins.
  const codes = refusalCodes(d.rules);

  // 12b. One thing each (REQ-DEPTH-016). Every refusal code needs a rule of its
  //      own, and a criterion checks one refusal, so each gets its own test.
  const ownCode = new Map<string, string>(); // rule id -> its single refusal code
  for (const r of d.rules) {
    const c = refusalCodes([r]);
    if (c.length === 1 && !PRECEDENCE.test(r.text)) ownCode.set(r.id, c[0]!);
  }
  const mapped = new Set(ownCode.values());
  let unmapped = 0;
  for (const code of codes) {
    if (mapped.has(code)) continue;
    unmapped++;
    const first = d.rules.find((r) => r.text.includes(code));
    add({
      code: 'depth_code_unmapped',
      severity: 'error',
      line: first?.line ?? line,
      message: `${id}: \`${code}\` is named only in a rule that lists several codes; no rule says when \`${code}\` is returned.`,
      hint: `Give \`${code}\` a rule of its own that states one condition and this one code, for instance "- R9: A request for fewer than 500 points is refused with \`${code}\`." Split a rule that holds several limits into one rule per limit. A rule that lists all the codes may stay.`,
    });
  }
  let bundled = 0;
  const precedenceRules = new Set(d.rules.filter((r) => PRECEDENCE.test(r.text)).map((r) => r.id));
  for (const c of criteria) {
    const text = criterionText(c);
    const named = codes.filter((code) => text.includes(code));
    if (named.length < 2 || citedRules(text).some((r) => precedenceRules.has(r))) continue;
    bundled++;
    add({
      code: 'depth_criterion_bundled',
      severity: 'error',
      line: c.startLine,
      specId: c.id,
      message: `${c.id} checks ${named.length} refusals at once (${named.slice(0, 4).join(', ')}${named.length > 4 ? ', …' : ''}).`,
      hint: `Split it into one criterion per refusal code, each with its own id, its own input value and its own \`(rules: R<n>)\` tag, for instance "- 400 points is refused with \`${named[0]}\` (rules: R2)". One criterion becomes one test.`,
    });
  }
  if (codes.length >= 2 && !d.rules.some((r) => PRECEDENCE.test(r.text))) {
    add({
      code: 'depth_precedence_unstated',
      severity: 'error',
      line,
      message: `${id} names ${codes.length} refusal codes (${codes.slice(0, 4).join(', ')}${codes.length > 4 ? ', …' : ''}) and no rule says which one is returned when a request breaks more than one rule.`,
      hint: 'This is a business decision: ask the developer, and do not choose the order yourself. Write their answer as a rule, for instance "- R9: When more than one rule is broken, the first failing check in the order R1, R2, R3 gives the code.", then add a criterion and an example for a request that breaks two rules.',
      question: `For ${id}: when one request breaks more than one rule, which error code is returned — and in which order are the rules checked?`,
    });
  }

  // 13. Rules and properties (REQ-DEPTH-008): each rule is reached by a
  //     property through a criterion, or the spec says why examples are enough.
  const only = d.examplesOnly;
  if (only) {
    // A limit holds for a whole range of inputs: examples cannot stand in for a property (REQ-DEPTH-016).
    for (const r of only.rules) {
      const rule = d.rules.find((x) => x.id === r);
      const numbers = rule ? ruleValues(rule.text).numbers : [];
      if (numbers.length === 0) continue;
      add({
        code: 'depth_examples_only_invalid',
        severity: 'error',
        line: only.line,
        message: `${id}: the \`examples only:\` line names ${r}, which states a limit (${numbers.slice(0, 3).join(', ')}).`,
        hint: `A limit holds for every input in a range, so ${r} needs a property: "For every <input> beyond ${numbers[0]}, …". Take ${r} off the \`examples only:\` line and write that property, with \`covers\` listing a criterion that cites ${r}.`,
      });
    }
    if (reasonIsEmpty(only.reason)) {
      add({
        code: 'depth_examples_only_invalid',
        severity: 'error',
        line: only.line,
        message: `${id}: the \`examples only:\` line gives no real reason ("${only.reason || 'none'}").`,
        hint: 'Write why worked examples are enough for these rules, for instance `examples only: R5 — one fixed status check, pinned by A4 and E8`. If a rule holds for a whole range of inputs, write a property for it instead.',
      });
    }
    for (const r of only.rules) {
      if (declared.has(r)) continue;
      add({
        code: 'depth_unknown_rule',
        severity: 'error',
        line: only.line,
        message: `${id}: the \`examples only:\` line names ${r}, which the requirement does not declare.`,
        hint: `Name a rule that exists (${[...declared].join(', ') || 'none declared yet'}).`,
      });
    }
  }
  if (coverage.properties.length > 0 && !coverage.waived) {
    // A property reaches a rule when it covers a criterion citing the rule AND
    // speaks about the rule: one broad property over every criterion does not
    // count for rules whose values it never mentions.
    const reached = new Set<string>();
    const coveredOnly = new Map<string, string[]>(); // rule -> properties that cover it without speaking about it
    const byId = new Map(criteria.map((c) => [c.id, c]));
    const ruleText = new Map(d.rules.map((r) => [r.id, r.text]));
    for (const p of coverage.properties) {
      const text = `${p.title ?? ''}\n${p.body ?? ''}`;
      for (const covered of propertyFieldsOf(p).covers) {
        const c = byId.get(covered);
        if (!c) continue;
        for (const r of citedRules(criterionText(c))) {
          const rule = ruleText.get(r);
          if (rule === undefined) continue;
          // A rule with one refusal code is proved only by a property about
          // that code alone: "the code is one of {A, B, C}" proves none of them.
          if (propertyProvesRule(rule, text, codes)) reached.add(r);
          else coveredOnly.set(r, [...new Set([...(coveredOnly.get(r) ?? []), p.id.slice(id.length + 1)])]);
        }
      }
    }
    const exempt = new Set(
      only && !reasonIsEmpty(only.reason)
        ? only.rules.filter((r) => ruleValues(d.rules.find((x) => x.id === r)?.text ?? '').numbers.length === 0)
        : [],
    );
    const covering = (rule: string) => (coveredOnly.get(rule) ?? []).join(', ');
    const valuesOf = (text: string) => {
      const v = ruleValues(text);
      return [...v.literals.map((l) => `\`${l}\``), ...v.numbers.map(String)].slice(0, 4).join(' or ');
    };
    for (const r of d.rules) {
      if (reached.has(r.id) || exempt.has(r.id)) continue;
      add({
        code: 'depth_rule_no_property',
        severity: 'error',
        line: r.line,
        message: covering(r.id)
          ? `${id}: rule ${r.id} is reached by no property — ${covering(r.id)} covers its criterion but never mentions ${valuesOf(r.text)}.`
          : `${id}: rule ${r.id} is reached by no property.`,
        hint: covering(r.id)
          ? `${covering(r.id)} is about something else. Write a property about ${r.id} itself: its statement or oracle must hold ${valuesOf(r.text)}, and its \`covers\` must list a criterion that cites ${r.id}. If worked examples really are enough for ${r.id}, add the line \`examples only: ${r.id} — <why examples are enough>\` to the requirement.`
          : `Write a property that holds for every input ${r.id} speaks about, and list in its \`covers\` a criterion that cites ${r.id}. If worked examples really are enough for ${r.id}, add the line \`examples only: ${r.id} — <why examples are enough>\` to the requirement.`,
      });
    }
  }

  // Warning (REQ-DEPTH-008): a property generates a quantity the Data section
  // never declares, so nobody reviewed its bound.
  if (d.fields.length > 0) {
    const fieldNames = d.fields.map((f) => norm(f.name)).filter(Boolean);
    for (const p of coverage.properties) {
      const inputs = propertyFieldsOf(p).inputs ?? '';
      for (const clause of inputs.split(';').map((c) => c.trim()).filter(Boolean)) {
        if (!/\d\s*\.\.\s*-?\d/.test(clause) || TEST_PARAMETER.test(clause)) continue;
        const name = norm(clause.split(/-?\d/)[0] ?? '');
        if (!name || fieldNames.some((f) => name.includes(f) || f.includes(name))) continue;
        add({
          code: 'depth_property_input_undeclared',
          severity: 'warning',
          line: p.startLine,
          specId: p.id,
          message: `${p.id} input "${clause}" names no field of ${id}'s \`## Data\`.`,
          hint: 'Declare the input under `## Data` so its bound is reviewed. When the business sets no upper limit, write `min 0` there; the range in the property is then only a test-generator bound.',
        });
      }
    }
  }

  // A criterion that names no concrete value cannot be turned into an assertion.
  let emptyCriteria = 0;
  for (const c of criteria) {
    const text = withoutRulesTag(criterionText(c));
    if (hasConcreteValue(text)) continue;
    emptyCriteria++;
    add({
      code: 'depth_criterion_no_value',
      severity: 'error',
      line: c.startLine,
      specId: c.id,
      message: `${c.id} names no concrete value (no number, no quoted or backticked value).`,
      hint: 'State the exact input and the exact result a test will assert, for instance "A value of 0 is refused with `OUT_OF_RANGE`". If you do not know the value, ask.',
      question: `For ${id}: what exact input and exact result should ${c.id} check ("${text.replace(/\s+/g, ' ').trim().slice(0, 100)}")?`,
    });
  }

  const checks: Record<string, boolean> = {
    intent: missingKeys.length === 0,
    rules: d.rules.length > 0 && unmapped === 0,
    data: dataStated,
    data_bounded: dataStated && unbounded === 0,
    examples: d.examples.length >= 2,
    examples_well_formed: d.examples.length > 0 && badExamples === 0 && emptyExamples === 0,
    rules_covered: d.rules.length > 0 && uncovered === 0,
    criteria_anchored: criteria.length > 0 && unanchored === 0 && unknown === 0 && emptyCriteria === 0 && bundled === 0,
    concrete_wording: d.rules.length > 0 && vague === 0 && open === 0,
    boundaries_covered: dataStated && boundaryGaps === 0,
    failure_case: dataStated && (d.fields.length === 0 || failureStated),
  };
  return { findings, checks: { requirementId: id, checks } };
}

export interface DepthReport {
  declaration: DepthDeclaration;
  /** Findings to report: every finding under `depth: full`, the declaration findings otherwise. */
  findings: DepthFinding[];
  /** 0..100, or null for a file with no requirement (REQ-DEPTH-004.A3). */
  score: number | null;
  requirements: RequirementDepthChecks[];
}

/** The share of depth checks passed, as a whole number from 0 to 100 (REQ-DEPTH-004). */
export function depthScore(requirements: RequirementDepthChecks[]): number | null {
  if (requirements.length === 0) return null;
  let passed = 0;
  let total = 0;
  for (const r of requirements) {
    for (const name of DEPTH_CHECKS) {
      total++;
      if (r.checks[name]) passed++;
    }
  }
  return Math.max(0, Math.min(100, Math.round((passed / total) * 100)));
}

/** Lint one parsed spec file against the depth contract. */
export function lintDepth(
  result: SpecExtractionResult,
  source: string,
  options: { projectRoot?: string; coverageOf?: (requirementId: string) => PropertyCoverage } = {},
): DepthReport {
  const { coverageOf } = options;
  const declaration = depthDeclaration(source);
  const requirements = result.specs.filter((s) => s.kind === 'requirement');
  const all: DepthFinding[] = [];
  const perRequirement: RequirementDepthChecks[] = [];
  for (const req of requirements) {
    const d = requirementDepth(result, source, req.id);
    if (!d) continue;
    const criteria = result.specs.filter((s) => s.kind === 'acceptance' && s.parentId === req.id);
    const report = checkRequirement(req, criteria, d, coverageOf?.(req.id));
    all.push(...report.findings);
    perRequirement.push(report.checks);
  }

  const findings: DepthFinding[] = [];
  if (declaration.kind === 'invalid') {
    findings.push({
      code: 'depth_declaration_invalid',
      severity: 'error',
      line: declaration.line,
      message: `Frontmatter \`depth: ${declaration.detail}\` is not a depth declaration.`,
      hint: 'Write `depth: full`, or `depth: legacy — <reason>` for a spec written before the depth contract.',
    });
  } else if (declaration.kind === 'none' && requirements.length > 0) {
    findings.push({
      code: 'spec_depth_undeclared',
      // A project may require the declaration (REQ-DEPTH-011).
      severity: depthRequired(options.projectRoot) ? 'error' : 'warning',
      message: 'No `depth` key in the frontmatter — the depth contract (intent, rules, data, examples) is not checked.',
      hint: 'Add `depth: full` to the frontmatter of a new spec. For a spec written before the contract, add `depth: legacy — <reason>`.',
    });
  }
  if (declaration.kind === 'full') findings.push(...all);

  return { declaration, findings, score: depthScore(perRequirement), requirements: perRequirement };
}
