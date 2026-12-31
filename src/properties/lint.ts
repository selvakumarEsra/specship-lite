/**
 * Property lint — the ten rules (PROP-DOC, REQ-PROP-002 … REQ-PROP-008).
 * No rule caps how many properties a requirement declares (REQ-PROP-004.A3).
 *
 * | Rule                       | Fails when                                                        | Severity |
 * | prop_missing               | no property and no waiver (with a reason)                         | error    |
 * | prop_ledger_incomplete     | a criterion, target×kind or signal has no disposition             | error    |
 * | prop_business_missing      | targets touch money / entitlements / state, no `business` tag     | error    |
 * | prop_target_unresolved     | target matches no symbol or more than one, and is not `new:`      | error    |
 * | prop_target_unrelated      | target not in implementations nor within two call hops of one     | error    |
 * | prop_inputs_missing        | no domain, or a numeric / string input without bounds             | error    |
 * | prop_oracle_tautology      | oracle calls the target on both sides, or restates the statement  | error    |
 * | prop_kind_unknown          | kind outside the catalog, or stateful without model and commands  | error    |
 * | prop_uncovered_invariant   | an invariant-classified criterion no property covers              | error    |
 * | prop_duplicate             | two properties share target, kind and oracle                      | warning  |
 *
 * Pure over (spec source, context): rules that need the graph run only when a
 * code view is given, and the ledger / file-existence checks only when a
 * project root is given.
 */

import { depthDeclaration } from '../spec-depth/parse';
import * as fs from 'fs';
import * as path from 'path';
import type { Spec } from '../types';
import type { SpecExtractionResult } from '../extraction/specs/types';
import { PROPERTY_KINDS, isPropertyKind } from './catalog';
import {
  parseFrontmatterWaiver,
  parseTarget,
  parseWaiver,
  propertyFieldsOf,
  requirementOwnProse,
  targetFunctionName,
  type PropertyFields,
  type Waiver,
} from './parse';
import { withinCallHops, type PropertyCodeView } from './code-view';
import { BUSINESS_SOURCES, harvestSignals, requirementSlice, resolveTarget, ledgerSignals } from './harvest';
import { checkLedger, dispositionProblem, loadLedger, LEDGER_DIR } from './ledger';

export const PROPERTY_RULES = [
  'prop_missing',
  'prop_ledger_incomplete',
  'prop_business_missing',
  'prop_business_ruled_out',
  'prop_target_unresolved',
  'prop_target_unrelated',
  'prop_inputs_missing',
  'prop_oracle_tautology',
  'prop_kind_unknown',
  'prop_uncovered_invariant',
  'prop_duplicate',
] as const;

export type PropertyRule = (typeof PROPERTY_RULES)[number];

export interface PropertyFinding {
  code: PropertyRule;
  severity: 'error' | 'warning';
  line?: number;
  specId: string;
  message: string;
}

export interface PropertyLintContext {
  /** Enables the ledger check, domain signals and the no-index target-file check. */
  projectRoot?: string;
  /** The index-backed view; enables target resolution, the hop check and code signals. */
  codeView?: PropertyCodeView | null;
}

/**
 * The business signals a requirement's ledger rules out, each with the reason
 * it gives: a `signals` row that says DOES NOT APPLY (or NOT APPLICABLE) with a
 * specific reason. Empty with no project or no ledger.
 */
export function businessRulings(projectRoot: string | undefined, requirementId: string, keys: readonly string[], propertyIds: Set<string>): Map<string, string> {
  const out = new Map<string, string>();
  if (!projectRoot) return out;
  const signals = (loadLedger(projectRoot, requirementId).doc?.signals ?? {}) as Record<string, unknown>;
  for (const key of keys) {
    const text = String(signals[key] ?? '').trim();
    const m = /^(?:DOES NOT APPLY|NOT APPLICABLE)\b\s*[—–:-]?\s*([\s\S]+)$/i.exec(text);
    // The strict check: a reason that says nothing ("n/a", "not relevant") rules nothing out.
    if (m && dispositionProblem(text, requirementId, propertyIds, true) === null) out.set(key, m[1]!.trim());
  }
  return out;
}

/** Words that classify a criterion as an invariant (prop_uncovered_invariant). */
const INVARIANT_WORDS =
  /\b(never|always|at all times|at most|at least|no more than|no less than|must not exceed|for every|for all|for any)\b/i;

/** An `inputs` field that states no domain: `none`, or a bound left open. */
const OPEN_INPUTS =
  /^\s*(none|n\/a|not applicable|tbd|unknown)\b|open question|not (yet )?(specified|defined|decided|known|stated|given)|unspecified|\bpending\b|to be (confirmed|decided|defined|determined|specified|agreed)|<\s*OPEN\b/i;

const NUMERIC_INPUT =
  /\b(int|integer|long|short|decimal|bigdecimal|number|numeric|float|double|amount|count|quantity|price|fee|rate|balance|age|size|percent(age)?|money|total|limit)\b/i;
const STRING_INPUT = /\b(string|text|name|str|email|iban|bic|description|label|message|chars?|characters|reference|username)\b/i;
const BOUNDED =
  /(\.\.|<=|>=|≤|≥|<|>|\bbetween\b|\bat most\b|\bat least\b|\bup to\b|\bno more than\b|\bmax\w*\b|\bmin\w*\b|\blength\b|\blen\b|\bin\s*[[{(]|\bin\b[^;]*\bset\b|\bone of\b|\bfrom\b[^;]*\bto\b|\bmatching\b|\bpattern\b|\/[^/]+\/|\bpositive\b|\bnon-?negative\b|\bdp\b|\benum\b|\bnon-?empty\b)/i;

/** True when an `inputs` clause is numeric or string and carries no bound. */
export function unboundedClause(clause: string): boolean {
  if (!NUMERIC_INPUT.test(clause) && !STRING_INPUT.test(clause)) return false;
  return !BOUNDED.test(clause);
}

function words(text: string): string[] {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().split(/\s+/).filter(Boolean);
}

function sameWords(a: string, b: string): boolean {
  const wa = [...new Set(words(a))].sort();
  const wb = [...new Set(words(b))].sort();
  return wa.length > 0 && wa.length === wb.length && wa.every((w, i) => w === wb[i]);
}

/** Split an oracle at its first top-level comparison; null when it has none. */
function oracleSides(oracle: string): [string, string] | null {
  const m = oracle.match(/\s*(===|!==|==|!=|<=|>=|\bequals\b|(?<![-=])>(?!=)|<(?![=-]))\s*/);
  if (!m || m.index === undefined) return null;
  return [oracle.slice(0, m.index).trim(), oracle.slice(m.index + m[0].length).trim()];
}

/**
 * The argument text of each outermost call to `fn` in `expr`, whitespace
 * removed. `f(f(x))` yields `["f(x)"]`, so an idempotence oracle
 * `f(f(x)) == f(x)` compares different calls and is not a tautology, while
 * `f(x).a == f(x).b` re-runs the same call on both sides and is.
 */
export function outermostCallArgs(expr: string, fn: string): string[] {
  const out: string[] = [];
  const re = new RegExp(`(?<![\\w$.])${fn.replace(/[$]/g, '\\$')}\\s*\\(`, 'g');
  let m: RegExpExecArray | null;
  let resumeAt = 0;
  while ((m = re.exec(expr)) !== null) {
    if (m.index < resumeAt) continue;
    let depth = 1;
    let i = m.index + m[0].length;
    const start = i;
    for (; i < expr.length && depth > 0; i++) {
      if (expr[i] === '(') depth++;
      else if (expr[i] === ')') depth--;
    }
    out.push(expr.slice(start, i - 1).replace(/\s+/g, ''));
    resumeAt = i;
    re.lastIndex = i;
  }
  return out;
}

/** Why an oracle is a tautology, or null (REQ-PROP-003.A4 / A5). */
export function oracleTautology(oracle: string, statement: string, targetSymbol: string | undefined): string | null {
  const sides = oracleSides(oracle);
  if (sides) {
    const [left, right] = sides;
    if (left.replace(/\s+/g, '') === right.replace(/\s+/g, '') && left.length > 0) {
      return 'both sides of the oracle are the same expression';
    }
    if (targetSymbol) {
      const fn = targetFunctionName(targetSymbol);
      const l = outermostCallArgs(left, fn);
      const r = new Set(outermostCallArgs(right, fn));
      const same = l.find((args) => r.has(args));
      if (same !== undefined) {
        return `the oracle calls the target ${fn}(${same}) on both sides, so it re-runs the logic it should check`;
      }
    }
  }
  if (sameWords(oracle, statement)) return 'the oracle restates the statement instead of saying what must hold';
  return null;
}

/** Requirement-level then document-level waiver. */
function waiverFor(lines: string[], req: Spec, children: Spec[], document: Spec | undefined): Waiver | null {
  const prose = requirementOwnProse(lines, req, children);
  const own = parseWaiver(prose.text, prose.startLine);
  if (own) return own;
  return parseFrontmatterWaiver((document?.metadata as Record<string, unknown> | undefined)?.properties);
}

/** The waiver covering a requirement, if any (REQ-PROP-009.A4 shows it in the plan). */
export function requirementWaiver(result: SpecExtractionResult, source: string, requirementId: string): Waiver | null {
  const req = result.specs.find((s) => s.id === requirementId && s.kind === 'requirement');
  if (!req) return null;
  const children = result.specs.filter((s) => s.parentId === requirementId && (s.kind === 'acceptance' || s.kind === 'property'));
  return waiverFor(source.split(/\r?\n/), req, children, result.specs.find((s) => s.kind === 'document'));
}

function fileExists(projectRoot: string, rel: string): boolean {
  try {
    return fs.statSync(path.join(projectRoot, rel)).isFile();
  } catch {
    return false;
  }
}

function sampleRows(rows: string[], n = 3): string {
  const head = rows.slice(0, n).join(', ');
  return rows.length > n ? `${head} and ${rows.length - n} more` : head;
}

/**
 * Lint every requirement in one parsed spec file against the property rules.
 * Called by `lintSpecSource`, so `specship lint` and the readiness gate agree.
 */
export function lintProperties(
  result: SpecExtractionResult,
  source: string,
  ctx: PropertyLintContext = {}
): PropertyFinding[] {
  const out: PropertyFinding[] = [];
  const lines = source.split(/\r?\n/);
  const document = result.specs.find((s) => s.kind === 'document');
  const requirements = result.specs.filter((s) => s.kind === 'requirement');

  for (const req of requirements) {
    const slice = requirementSlice(result, source, req.id);
    if (!slice) continue;
    const { criteria, properties } = slice;
    const add = (code: PropertyRule, severity: 'error' | 'warning', message: string, line?: number, specId = req.id) =>
      out.push({ code, severity, line: line ?? req.startLine, specId, message });

    // prop_missing — the waiver is the single exit (REQ-PROP-002).
    if (properties.length === 0) {
      const waiver = waiverFor(lines, req, [...criteria, ...properties], document);
      if (waiver && waiver.reason.length > 0) continue;
      if (waiver) {
        add('prop_missing', 'error', `${req.id} waives properties with \`properties: none\` but gives no reason — write \`properties: none — <reason>\`.`, waiver.line);
      } else {
        add('prop_missing', 'error', `${req.id} declares no property — add a \`## Properties\` block, or waive with \`properties: none — <reason>\`.`);
      }
      continue;
    }

    const fieldsById = new Map<string, PropertyFields>(properties.map((p) => [p.id, propertyFieldsOf(p)]));
    const implSymbols = ctx.codeView
      ? slice.implementations.map((i) => resolveTarget(ctx.codeView!, i)).filter((s): s is NonNullable<typeof s> => s !== null)
      : [];

    for (const p of properties) {
      const f = fieldsById.get(p.id)!;
      const at = (code: PropertyRule, message: string, severity: 'error' | 'warning' = 'error') =>
        add(code, severity, message, p.startLine, p.id);

      // prop_kind_unknown
      if (!f.kind || !isPropertyKind(f.kind)) {
        at('prop_kind_unknown', `${p.id} has ${f.kind ? `kind "${f.kind}", which is` : 'no kind —'} outside the catalog (${PROPERTY_KINDS.join(', ')}).`);
      } else if (f.kind === 'stateful' && (!f.model || !f.commands)) {
        const missing = [!f.model && 'model', !f.commands && 'commands'].filter(Boolean).join(' and ');
        at('prop_kind_unknown', `${p.id} is stateful but has no ${missing} — a stateful property names the model it tracks and the commands it sequences.`);
      }

      // prop_inputs_missing
      if (!f.inputs) {
        at('prop_inputs_missing', `${p.id} gives no inputs — state the generator domain with its bounds and preconditions.`);
      } else if (/\bQUESTION\b/.test(f.inputs)) {
        at('prop_inputs_missing', `${p.id} still has an open QUESTION in its inputs — a bound must come from the spec or the developer, not a guess.`);
      } else if (OPEN_INPUTS.test(f.inputs.replace(/`[^`]*`/g, ''))) {
        // A value quoted in backticks is a literal of the domain (a status named `Pending`), not open wording.
        // "none — bounds pending" is an open question in other words: there is
        // no domain to generate from (found with Gemini on 2026-12-30).
        at('prop_inputs_missing', `${p.id} gives no input domain ("${f.inputs.slice(0, 60)}") — a property needs the domain it holds over; ask the developer for the bounds, do not leave them open.`);
      } else {
        const loose = f.inputs.split(';').map((c) => c.trim()).filter((c) => c && unboundedClause(c));
        if (loose.length > 0) {
          at('prop_inputs_missing', `${p.id} input "${loose[0]}" has no bounds — give a range, a length, a set or a pattern.`);
        }
      }

      // prop_oracle_tautology
      const target = parseTarget(f.target);
      if (!f.oracle) {
        at('prop_oracle_tautology', `${p.id} has no oracle — state what must hold without re-running the target.`);
      } else {
        const why = oracleTautology(f.oracle, p.title, target?.symbol);
        if (why) at('prop_oracle_tautology', `${p.id}: ${why}.`);
      }

      // prop_target_unresolved / prop_target_unrelated
      if (!target) {
        at('prop_target_unresolved', `${p.id} ${f.target ? `target "${f.target}" is not \`path:Symbol\`` : 'has no target'} — name the function or flow entry point under test, or \`new:path:Symbol\` for code not yet written.`);
      } else if (!target.isNew) {
        const key = `${target.filePath}:${target.symbol}`;
        if (ctx.codeView) {
          const hits = ctx.codeView.findSymbols(target.filePath, target.symbol);
          if (hits.length !== 1) {
            at('prop_target_unresolved', hits.length === 0
              ? `${p.id} target ${key} matches no symbol in the index.`
              : `${p.id} target ${key} matches ${hits.length} symbols (overloads?) — name exactly one.`);
          } else {
            const inImpls = slice.implementations.some((i) => i.replace(/::/g, '.') === key.replace(/::/g, '.'));
            if (!inImpls && !withinCallHops(ctx.codeView, hits[0]!, implSymbols, 2)) {
              at('prop_target_unrelated', `${p.id} target ${key} is not in ${req.id}'s implementations and not within two call hops of one.`);
            }
          }
        } else if (ctx.projectRoot && !fileExists(ctx.projectRoot, target.filePath)) {
          at('prop_target_unresolved', `${p.id} target file ${target.filePath} does not exist.`);
        }
      }
    }

    // prop_uncovered_invariant
    const covered = new Set(properties.flatMap((p) => fieldsById.get(p.id)!.covers));
    for (const c of criteria) {
      if (INVARIANT_WORDS.test(c.body ?? c.title) && !covered.has(c.id)) {
        add('prop_uncovered_invariant', 'error', `${c.id} states an invariant but no property of ${req.id} covers it — add one with \`covers: ${c.id.slice(req.id.length + 1)}\`.`, c.startLine, c.id);
      }
    }

    // prop_duplicate
    const seen = new Map<string, string>();
    for (const p of properties) {
      const f = fieldsById.get(p.id)!;
      if (!f.target || !f.kind || !f.oracle) continue;
      const key = `${f.target.replace(/::/g, '.')}|${f.kind}|${f.oracle.replace(/\s+/g, '')}`;
      const first = seen.get(key);
      if (first) add('prop_duplicate', 'warning', `${p.id} has the same target, kind and oracle as ${first} — merge them and keep the stronger statement.`, p.startLine, p.id);
      else seen.set(key, p.id);
    }

    // Harvest-backed rules: ledger and business.
    if (!ctx.projectRoot && !ctx.codeView) continue;
    const harvest = harvestSignals(slice, ctx);

    // prop_business_missing
    if (ctx.codeView) {
      const touching = harvest.signals.filter((s) => BUSINESS_SOURCES.has(s.source));
      const tagged = properties.some((p) => fieldsById.get(p.id)!.tags.includes('business'));
      if (touching.length > 0 && !tagged) {
        // A signal is a word in the code. The ledger is where a person says the
        // word is not about money, entitlements or a lifecycle (REQ-PROP-008.A3).
        const ruledOut = businessRulings(ctx.projectRoot, req.id, touching.map((s) => s.key), new Set(properties.map((p) => p.id)));
        const open = touching.filter((s) => !ruledOut.has(s.key));
        if (open.length > 0) {
          const kinds = [...new Set(open.map((s) => s.source === 'security' ? 'entitlements' : s.source === 'state' ? 'lifecycle state' : 'money'))];
          add('prop_business_missing', 'error', `${req.id}'s targets touch ${kinds.join(', ')} (${open[0]!.text} in ${open[0]!.location}) but no property is tagged business.`);
        } else {
          const first = touching[0]!;
          add(
            'prop_business_ruled_out',
            'warning',
            `${req.id} has no business property: its ledger marks ${touching.length} signal(s) as not about money, entitlements or lifecycle state ` +
              `(\`${first.text}\` in ${first.location}: ${ruledOut.get(first.key)}). Only a person can say that is right; it is confirmed at approval 1.`,
          );
        }
      }
    }

    // prop_ledger_incomplete
    if (ctx.projectRoot) {
      const loaded = loadLedger(ctx.projectRoot, req.id);
      const check = checkLedger(
        {
          requirementId: req.id,
          criteria: criteria.map((c) => c.id),
          targets: slice.targets,
          signals: ledgerSignals(harvest.signals, !!ctx.codeView),
          propertyIds: properties.map((p) => p.id),
          strictReasons: depthDeclaration(source).kind === 'full',
        },
        loaded
      );
      const rel = path.join(LEDGER_DIR, `${req.id}.yaml`);
      if (check.parseError) {
        add('prop_ledger_incomplete', 'error', `${req.id}'s ledger ${rel} is not valid YAML: ${check.parseError}.`);
      } else if (check.fileMissing) {
        add('prop_ledger_incomplete', 'error', `${req.id} has properties but no ledger — run \`specship properties ledger ${req.id} --write\` and disposition every row in ${rel}.`);
      } else if (check.missing.length > 0 || check.invalid.length > 0) {
        const parts: string[] = [];
        if (check.missing.length > 0) parts.push(`${check.missing.length} row(s) missing: ${sampleRows(check.missing)}`);
        if (check.invalid.length > 0) parts.push(`${check.invalid.length} row(s) not dispositioned: ${sampleRows(check.invalid.map((i) => `${i.row} (${i.problem})`))}`);
        add('prop_ledger_incomplete', 'error', `${req.id}'s ledger ${rel} is incomplete — ${parts.join('; ')}.`);
      }
    }
  }
  return out;
}
