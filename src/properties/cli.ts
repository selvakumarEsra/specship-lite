/**
 * `specship properties <harvest|ledger|prompt> <REQ-ID>` (PROP-DOC,
 * REQ-PROP-006 / REQ-PROP-007 / REQ-PROP-010).
 *
 * Returns the text and the exit code rather than printing or exiting, so the
 * command registration in `src/bin/specship.ts` stays thin and tests drive
 * this directly.
 */

import * as fs from 'fs';
import * as path from 'path';
import * as YAML from 'yaml';
import { MarkdownSpecExtractor } from '../extraction/specs/markdown-spec-extractor';
import { findSpecFile } from '../spec-quality/postcheck';
import { harvestSignals, formatHarvest, linkedDomainFacts, requirementSlice, resolveTarget, CODE_SOURCES, type RequirementSlice } from './harvest';
import { checkLedger, ledgerSkeleton, loadLedger, prefillLedger, writeLedger, type LedgerRequirement } from './ledger';
import { buildCriticPrompt, buildDiscoveryPrompt, type PromptInputs } from './prompts';
import type { PropertyCodeView } from './code-view';
import { parseTarget, propertyFieldsOf, requirementOwnProse } from './parse';
import { citedRules, depthDeclaration, parseDepthSections, propertyProvesRule, reasonIsEmpty, refusalCodes } from '../spec-depth/parse';

export interface PropertiesCliOptions {
  projectRoot: string;
  codeView?: PropertyCodeView | null;
}

export interface CliResult {
  output: string;
  exitCode: number;
}

const USAGE = 'Usage: specship properties <harvest|ledger|prompt> <REQ-ID> [--json] [--write] [--critic]';

function loadSlice(projectRoot: string, requirementId: string): RequirementSlice | null {
  const file = findSpecFile(projectRoot, requirementId);
  if (!file) return null;
  const source = fs.readFileSync(file, 'utf-8');
  const rel = path.relative(projectRoot, file);
  const result = new MarkdownSpecExtractor(rel, source).extract();
  return requirementSlice(result, source, requirementId);
}

function ledgerRequirement(slice: RequirementSlice, signals: ReturnType<typeof harvestSignals>['signals'], codeAvailable: boolean): LedgerRequirement {
  return {
    requirementId: slice.requirement.id,
    criteria: slice.criteria.map((c) => c.id),
    targets: slice.targets,
    signals: signals.filter((s) => codeAvailable || !CODE_SOURCES.has(s.source)),
    propertyIds: slice.properties.map((p) => p.id),
    // The same rule the lint applies, so `properties ledger` and the lint agree.
    strictReasons: depthDeclaration(slice.lines.join('\n')).kind === 'full',
  };
}

/**
 * The ledger rows the spec itself answers (REQ-DEPTH-013): a criterion a
 * property covers, a target and kind a property has, a rule a property reaches
 * or the `examples only:` line names, a data field a property's inputs name,
 * and a number or word inside a covered criterion.
 */
export function derivedDispositions(slice: RequirementSlice, signals: ReturnType<typeof harvestSignals>['signals']): Record<string, string> {
  const out: Record<string, string> = {};
  const reqId = slice.requirement.id;
  const short = (id: string) => id.slice(reqId.length + 1);
  const props = slice.properties.map((p) => ({ id: short(p.id), fields: propertyFieldsOf(p) }));
  const list = (verb: string, ids: string[]) => `${verb} ${[...new Set(ids)].join(', ')}`;
  const norm = (s: string) => s.toLowerCase().replace(/[^a-z]/g, '');

  const bodyOf = new Map(slice.properties.map((p) => [short(p.id), `${p.title ?? ''}\n${p.body ?? ''}`]));
  const covering = new Map<string, string[]>(); // criterion id -> property ids
  for (const c of slice.criteria) {
    const ids = props.filter((p) => p.fields.covers.includes(c.id)).map((p) => p.id);
    covering.set(c.id, ids);
    if (ids.length > 0) out[`criteria/${short(c.id)}`] = list('PROPERTY', ids);
  }
  for (const target of slice.targets) {
    const byKind = new Map<string, string[]>();
    for (const p of props) {
      const t = parseTarget(p.fields.target);
      if (!t || `${t.filePath}:${t.symbol}` !== target || !p.fields.kind) continue;
      byKind.set(p.fields.kind, [...(byKind.get(p.fields.kind) ?? []), p.id]);
    }
    for (const [kind, ids] of byKind) out[`targets/${target}/${kind}`] = list('APPLIES', ids);
  }

  const own = requirementOwnProse(slice.lines, slice.requirement, [...slice.criteria, ...slice.properties]).text.split(/\r?\n/);
  const depth = parseDepthSections(own);
  const only = depth.examplesOnly && !reasonIsEmpty(depth.examplesOnly.reason) ? depth.examplesOnly : null;
  const allCodes = refusalCodes(depth.rules);
  for (const rule of depth.rules) {
    const ids = slice.criteria
      .filter((c) => citedRules(c.body ?? c.title).includes(rule.id))
      .flatMap((c) => covering.get(c.id) ?? [])
      .filter((pid) => propertyProvesRule(rule.text, bodyOf.get(pid) ?? '', allCodes));
    const row = `signals/spec:rule:${reqId}:${rule.id}`;
    if (ids.length > 0) out[row] = list('COVERED BY', ids);
    else if (only && only.rules.includes(rule.id)) out[row] = `EXAMPLE — ${only.reason}`;
  }
  for (const field of depth.fields) {
    const name = norm(field.name);
    if (!name) continue;
    const ids = props
      .filter((p) => (p.fields.inputs ?? '').split(';').some((clause) => {
        const n = norm(clause.split(/-?\d|\bin\b|[<>=]/)[0] ?? '');
        return n !== '' && (n.includes(name) || name.includes(n));
      }))
      .map((p) => p.id);
    if (ids.length > 0) out[`signals/spec:data:${reqId}:${field.name}`] = list('COVERED BY', ids);
  }
  for (const s of signals) {
    if (s.source !== 'spec') continue;
    const ids = covering.get(s.location) ?? [];
    if (ids.length > 0) out[`signals/${s.key}`] = list('COVERED BY', ids);
  }
  // Code signals (REQ-DEPTH-015): a property that targets the symbol and is of
  // a kind the signal suggests answers it. Writing the code adds these rows;
  // without this the static gate fails on rows nobody could have filled earlier.
  for (const s of signals) {
    if (!CODE_SOURCES.has(s.source)) continue;
    const any = s.source === 'signature' || s.source === 'callers' || s.source === 'tests';
    const ids = props
      .filter((p) => {
        const t = parseTarget(p.fields.target);
        if (!t || `${t.filePath}:${t.symbol}` !== s.location) return false;
        return any || (!!p.fields.kind && (s.suggests as string[]).includes(p.fields.kind));
      })
      .map((p) => p.id);
    if (ids.length > 0) out[`signals/${s.key}`] = list('COVERED BY', ids);
  }
  return out;
}

/** The requirement's title and own prose, without its link blocks and waiver line. */
function requirementText(slice: RequirementSlice): string {
  const prose = requirementOwnProse(slice.lines, slice.requirement, [...slice.criteria, ...slice.properties]).text
    .split(/\r?\n/)
    .filter((l) => !/^\s*(implementations|verifies|properties)\s*:/i.test(l) && !/^\s*[-*]\s+\S+:\S+\s*$/.test(l))
    .filter((l) => !/^\s*#{1,6}\s*(acceptance|properties)\s*$/i.test(l))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return prose ? `${slice.requirement.title}\n${prose}` : slice.requirement.title;
}

export function runPropertiesCli(args: string[], options: PropertiesCliOptions): CliResult {
  const positional = args.filter((a) => !a.startsWith('--'));
  const [action, requirementId] = positional;
  const json = args.includes('--json');
  if (!action || !requirementId || !['harvest', 'ledger', 'prompt'].includes(action)) {
    return { output: USAGE, exitCode: 2 };
  }
  const { projectRoot } = options;
  const codeView = options.codeView ?? null;
  const slice = loadSlice(projectRoot, requirementId);
  if (!slice) {
    return { output: `${requirementId} is not a requirement in any spec under specs/ — nothing to harvest.`, exitCode: 1 };
  }
  const harvest = harvestSignals(slice, { projectRoot, codeView });

  if (action === 'harvest') {
    return { output: json ? JSON.stringify(harvest, null, 2) : formatHarvest(harvest), exitCode: 0 };
  }

  if (action === 'ledger') {
    const req = ledgerRequirement(slice, harvest.signals, !!codeView);
    const loaded = loadLedger(projectRoot, requirementId);
    if (args.includes('--write')) {
      if (loaded.parseError) {
        return { output: `Ledger ${loaded.path} is not valid YAML (${loaded.parseError}); fix it before writing.`, exitCode: 1 };
      }
      // Fill what the spec already answers; the model decides the rest (REQ-DEPTH-013).
      const { doc, filled } = prefillLedger(ledgerSkeleton(req, loaded.doc), derivedDispositions(slice, harvest.signals));
      const written = writeLedger(projectRoot, requirementId, doc);
      const after = checkLedger(req, loadLedger(projectRoot, requirementId));
      const open = after.missing.length + after.invalid.length;
      return {
        output: `Wrote ${path.relative(projectRoot, written)} — ${filled > 0 ? `${filled} row(s) filled from the spec; ` : ''}${open} row(s) still need a disposition.`,
        exitCode: 0,
      };
    }
    const check = checkLedger(req, loaded);
    if (json) return { output: JSON.stringify(check, null, 2), exitCode: check.parseError || check.fileMissing || check.missing.length || check.invalid.length ? 1 : 0 };
    const lines: string[] = [];
    if (check.parseError) lines.push(`Ledger ${loaded.path} is not valid YAML: ${check.parseError}`);
    else if (check.fileMissing) lines.push(`No ledger for ${requirementId} — run \`specship properties ledger ${requirementId} --write\`.`);
    for (const m of check.missing) lines.push(`missing  ${m}`);
    for (const i of check.invalid) lines.push(`open     ${i.row} — ${i.problem}`);
    const complete = !check.parseError && !check.fileMissing && lines.length === 0;
    if (complete) lines.push(`Ledger for ${requirementId} is complete.`);
    return { output: lines.join('\n'), exitCode: complete ? 0 : 1 };
  }

  // prompt
  const inputs: PromptInputs = {
    requirementId,
    // The title plus the requirement's own text: intent, rules, data and
    // examples are what the properties are derived from (REQ-DEPTH-005.A2).
    requirementText: requirementText(slice),
    criteria: slice.criteria.map((c) => ({ id: c.id, text: c.body ?? c.title })),
    targets: slice.targets.map((target) => {
      const sym = codeView ? resolveTarget(codeView, target) : null;
      return sym && codeView
        ? { target, signature: sym.signature, source: codeView.symbolSource(sym) }
        : { target };
    }),
    signals: harvest.signals,
    domainFacts: linkedDomainFacts(projectRoot, requirementId).map((d) => ({ id: d.id, title: d.title, body: d.body ?? undefined })),
  };
  if (args.includes('--critic')) {
    inputs.properties = slice.properties.map((p) => `${p.id}\n${p.body}`).join('\n\n');
    const loaded = loadLedger(projectRoot, requirementId);
    inputs.ledger = loaded.doc ? YAML.stringify(loaded.doc, { lineWidth: 0 }) : undefined;
    return { output: buildCriticPrompt(inputs), exitCode: 0 };
  }
  return { output: buildDiscoveryPrompt(inputs), exitCode: 0 };
}
