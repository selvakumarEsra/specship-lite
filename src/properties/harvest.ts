/**
 * The signal harvest (PROP-DOC, REQ-PROP-006).
 *
 * Collects numbered signals S1..Sn for one requirement from the spec, the
 * domain facts linked to it, and the source of its targets. Deterministic and
 * model-free: the same spec and index give the same list, in the same order,
 * with the same keys. The ledger refers to a signal by its key, which survives
 * renumbering when the spec changes.
 */

import * as fs from 'fs';
import * as path from 'path';
import type { Spec } from '../types';
import { MarkdownSpecExtractor } from '../extraction/specs/markdown-spec-extractor';
import type { SpecExtractionResult } from '../extraction/specs/types';
import type { PropertyKind } from './catalog';
import { parseTarget, propertyFieldsOf, requirementOwnProse } from './parse';
import { isTestPath, type CodeSymbol, type PropertyCodeView } from './code-view';
import { parseDepthSections } from '../spec-depth/parse';

export type SignalSource =
  | 'spec'
  | 'rule'
  | 'data'
  | 'domain'
  | 'jira'
  | 'signature'
  | 'validation'
  | 'paired'
  | 'state'
  | 'money'
  | 'ordering'
  | 'persistence'
  | 'security'
  | 'callers'
  | 'tests';

export interface Signal {
  /** Display id, S1..Sn in harvest order. */
  id: string;
  /** Stable key the ledger refers to. */
  key: string;
  source: SignalSource;
  /** A spec id, or `path:Symbol` for a code signal. */
  location: string;
  text: string;
  /** The property kinds this signal usually yields. */
  suggests: PropertyKind[];
}

/** Sources whose signals mean "this touches money, entitlements or lifecycle state" (REQ-PROP-008). */
export const BUSINESS_SOURCES: ReadonlySet<SignalSource> = new Set(['money', 'security', 'state']);

/** Code signal sources — required ledger rows only when an index is available (REQ-PROP-007.A3). */
export const CODE_SOURCES: ReadonlySet<SignalSource> = new Set([
  'signature', 'validation', 'paired', 'state', 'money', 'ordering', 'persistence', 'security', 'callers', 'tests',
]);

/**
 * Signals that say who uses a target, not what it does: its callers and the
 * tests that reach it. They are harvested as leads for finding properties and
 * are never ledger rows (REQ-PROP-007.A6): they change whenever other code or
 * another requirement's test changes, and a new one asks for no decision.
 */
export const USAGE_SOURCES: ReadonlySet<SignalSource> = new Set(['callers', 'tests']);

/** The signals a ledger must disposition: no usage signals, and no code signals without an index. */
export function ledgerSignals(signals: readonly Signal[], codeAvailable: boolean): Signal[] {
  return signals.filter((s) => !USAGE_SOURCES.has(s.source) && (codeAvailable || !CODE_SOURCES.has(s.source)));
}

/** One requirement's slice of a parsed spec file. */
export interface RequirementSlice {
  requirement: Spec;
  criteria: Spec[];
  properties: Spec[];
  /** `path:Symbol` of each `implementations:` link of the requirement and its criteria. */
  implementations: string[];
  /** Distinct targets: implementations first, then property targets (`new:` stripped). */
  targets: string[];
  document?: Spec;
  lines: string[];
}

export function requirementSlice(result: SpecExtractionResult, source: string, requirementId: string): RequirementSlice | null {
  const requirement = result.specs.find((s) => s.id === requirementId && s.kind === 'requirement');
  if (!requirement) return null;
  const criteria = result.specs.filter((s) => s.kind === 'acceptance' && s.parentId === requirementId);
  const properties = result.specs.filter((s) => s.kind === 'property' && s.parentId === requirementId);
  const owners = new Set([requirementId, ...criteria.map((c) => c.id)]);
  const implementations = [
    ...new Set(
      result.linkCandidates
        .filter((c) => c.kind === 'implements' && owners.has(c.specId) && c.targetQualifiedName)
        .map((c) => `${c.targetFilePath.replace(/\\/g, '/')}:${c.targetQualifiedName}`)
    ),
  ];
  const propertyTargets = properties
    .map((p) => parseTarget(propertyFieldsOf(p).target))
    .filter((t): t is NonNullable<typeof t> => t !== null)
    .map((t) => `${t.filePath}:${t.symbol}`);
  return {
    requirement,
    criteria,
    properties,
    implementations,
    targets: [...new Set([...implementations, ...propertyTargets])],
    document: result.specs.find((s) => s.kind === 'document'),
    lines: source.split(/\r?\n/),
  };
}

// ---------------------------------------------------------------------------
// Spec signals
// ---------------------------------------------------------------------------

const UNIT =
  '%|percent|ms|milliseconds?|s|secs?|seconds?|mins?|minutes?|h|hrs?|hours?|days?|weeks?|months?|years?|' +
  'bytes?|kb|mb|gb|chars?|characters?|items?|requests?|attempts?|retries|times|rows|records|pages?|dp|' +
  'decimal places|eur|euros?|usd|gbp|inr|cents?|calls|entries|users|accounts';
const BOUND = 'at most|at least|no more than|no less than|up to|within|under|over|more than|fewer than|less than|maximum|minimum|max|min';
const NUMBER = new RegExp(
  `(?<![\\w.-])(?:(${BOUND})\\s+)?(\\d+(?:[.,]\\d+)*(?:e\\d+)?(?:\\s*\\.\\.\\s*-?\\d+(?:[.,]\\d+)*(?:e\\d+)?)?)(?:\\s*(${UNIT})\\b)?`,
  'gi'
);
const NARROWING = /\b(never|always|only|at most|at least|no more than|must not|every)\b/gi;

function stripIds(text: string): string {
  // Spec ids and version strings are not limits.
  return text
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/\b[A-Z][A-Z0-9]*(?:-[A-Z0-9]+)+(?:\.[AP]\d+)?\b/g, ' ')
    .replace(/\bv?\d+\.\d+\.\d+\b/g, ' ');
}

function specSignalsFor(location: string, text: string): Array<Omit<Signal, 'id'>> {
  const out: Array<Omit<Signal, 'id'>> = [];
  const clean = stripIds(text);
  for (const m of clean.matchAll(NUMBER)) {
    const phrase = m[0].replace(/\s+/g, ' ').trim();
    if (!m[1] && !m[3] && /^\d$/.test(m[2] ?? '')) {
      // A bare single digit with no unit or bound is almost always prose
      // ("two passes", list numbering) — keep only when it carries a unit.
      continue;
    }
    out.push({
      key: `spec:number:${location}:${phrase.toLowerCase()}`,
      source: 'spec',
      location,
      text: phrase,
      suggests: ['invariant', 'total', 'monotonic'],
    });
  }
  for (const m of clean.matchAll(NARROWING)) {
    const word = m[0].toLowerCase();
    out.push({
      key: `spec:word:${location}:${word}`,
      source: 'spec',
      location,
      text: word,
      suggests: ['invariant', 'total', 'monotonic'],
    });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Code signals
// ---------------------------------------------------------------------------

interface CodePattern {
  source: SignalSource;
  re: RegExp;
  suggests: PropertyKind[];
}

/** Token patterns per signal source, across Java, TypeScript, Python and Go. */
const CODE_PATTERNS: CodePattern[] = [
  {
    source: 'validation',
    re: /@(?:NotNull|NotBlank|NotEmpty|Size|Min|Max|DecimalMin|DecimalMax|Positive|PositiveOrZero|Negative|NegativeOrZero|Pattern|Email|Digits|Past|Future|Valid)\b|\bz\.\w+\(\)(?:\.\w+\([^)]*\))*|\bField\(|\bcon(?:int|str|decimal|float|list)\b|@(?:field_)?validator\b|\bthrow new \w+(?:Exception|Error)\b|\braise \w+(?:Error|Exception)\b|\berrors\.New\b|\bfmt\.Errorf\b|\bthrow new Error\b/g,
    suggests: ['total'],
  },
  {
    source: 'state',
    re: /\b[A-Z]\w*(?:Status|State)\b|\bset(?:Status|State)\b|\b(?:[Ss]tatus|[Ss]tate)\s*(?:===?|=|:)/g,
    suggests: ['stateful', 'invariant'],
  },
  {
    source: 'money',
    re: /\bBigDecimal\b|\bMoney\b|\bMonetaryAmount\b|\bCurrency\b|\bRoundingMode\b|\bsetScale\b|\bdecimal\.Decimal\b|\bDecimal\(|\b(?:amount|balance|fee|fees|interest|price|debit|credit|currency)\w*\b/gi,
    suggests: ['conservation', 'model'],
  },
  {
    source: 'ordering',
    re: /\bComparator\b|\bcompareTo\b|\bsort(?:ed|By)?\b|\borderBy\b|\bORDER BY\b|\b(?:page|pageSize|offset|cursor|cutoff|cutOff)\b|\bLocalDate(?:Time)?\b|\bInstant\b|\bisBefore\b|\bisAfter\b/g,
    suggests: ['metamorphic', 'monotonic'],
  },
  {
    source: 'persistence',
    re: /@Transactional\b|@Column\([^)]*unique\s*=\s*true[^)]*\)|\bUNIQUE\b|@Retryable\b|\bidempoten\w*|\bidempotencyKey\b|@Version\b|\bON CONFLICT\b|\bupsert\b|\bINSERT\b/gi,
    suggests: ['idempotence', 'invariant'],
  },
  {
    source: 'security',
    re: /@PreAuthorize\b|@RolesAllowed\b|@Secured\b|\bhasRole\b|\bhasAuthority\b|\bisAuthorized\b|\bpermission\w*|\bentitlement\w*|\btenant\w*|\bownerId\b/gi,
    suggests: ['authorization'],
  },
];

/** Paired operations that suggest a round-trip. */
const PAIRS: Array<[string, string]> = [
  ['encode', 'decode'],
  ['serialize', 'deserialize'],
  ['marshal', 'unmarshal'],
  ['parse', 'format'],
  ['encrypt', 'decrypt'],
  ['compress', 'decompress'],
  ['add', 'remove'],
  ['open', 'close'],
  ['push', 'pop'],
  ['lock', 'unlock'],
  ['to', 'from'],
];

function pairedPartner(name: string, siblings: string[]): string | null {
  const lower = name.toLowerCase();
  for (const [a, b] of PAIRS) {
    for (const [mine, other] of [[a, b], [b, a]] as const) {
      if (!lower.startsWith(mine)) continue;
      const rest = name.slice(mine.length);
      if (mine === 'to' || mine === 'from') {
        if (!/^[A-Z]/.test(rest)) continue;
      }
      const want = (other + rest).toLowerCase();
      const hit = siblings.find((s) => s.toLowerCase() === want);
      if (hit) return hit;
    }
  }
  return null;
}

function codeSignalsFor(view: PropertyCodeView, target: string, symbol: CodeSymbol): Array<Omit<Signal, 'id'>> {
  const out: Array<Omit<Signal, 'id'>> = [];
  const src = view.symbolSource(symbol);
  const firstLine = (src.split(/\r?\n/).find((l) => l.trim().length > 0) ?? '').trim();
  const signature = (symbol.signature ?? firstLine).replace(/\s+/g, ' ').trim();
  out.push({
    key: `signature:${target}`,
    source: 'signature',
    location: target,
    text: signature,
    suggests: ['total'],
  });
  const siblings = view.siblingNames(symbol.filePath);
  const partner = pairedPartner(symbol.name, siblings);
  if (partner) {
    out.push({
      key: `paired:${target}:${partner}`,
      source: 'paired',
      location: target,
      text: `${symbol.name} / ${partner}`,
      suggests: ['round-trip'],
    });
  }
  for (const pattern of CODE_PATTERNS) {
    const seen = new Set<string>();
    for (const m of src.matchAll(pattern.re)) {
      const token = m[0].replace(/\s+/g, ' ').trim();
      const norm = token.toLowerCase();
      if (seen.has(norm)) continue;
      seen.add(norm);
      out.push({
        key: `${pattern.source}:${target}:${norm}`,
        source: pattern.source,
        location: target,
        text: token,
        suggests: pattern.suggests,
      });
    }
  }
  const callers = view
    .callers(symbol)
    .filter((c) => c.id !== symbol.id)
    .sort((a, b) => a.filePath.localeCompare(b.filePath) || a.qualifiedName.localeCompare(b.qualifiedName));
  const seenCallers = new Set<string>();
  for (const c of callers) {
    const where = `${c.filePath}:${c.qualifiedName.replace(/::/g, '.')}`;
    if (seenCallers.has(where)) continue;
    seenCallers.add(where);
    const test = isTestPath(c.filePath);
    out.push({
      key: `${test ? 'tests' : 'callers'}:${target}:${where}`,
      source: test ? 'tests' : 'callers',
      location: target,
      text: where,
      suggests: test ? ['invariant'] : ['invariant', 'total'],
    });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Domain facts
// ---------------------------------------------------------------------------

function collectMd(dir: string, out: string[]): void {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) collectMd(p, out);
    else if (e.name.endsWith('.md')) out.push(p);
  }
}

/** Domain facts under `specs/domain/` attached to the requirement by `parent_id` / `depends_on`. */
export function linkedDomainFacts(projectRoot: string, requirementId: string): Spec[] {
  const files: string[] = [];
  collectMd(path.join(projectRoot, 'specs', 'domain'), files);
  const out: Spec[] = [];
  for (const abs of files) {
    let source: string;
    try {
      source = fs.readFileSync(abs, 'utf-8');
    } catch {
      continue;
    }
    const rel = path.relative(projectRoot, abs).replace(/\\/g, '/');
    const fact = new MarkdownSpecExtractor(rel, source).extract().specs.find((s) => s.kind === 'domain');
    if (!fact) continue;
    const deps = (fact.metadata as Record<string, unknown> | undefined)?.depends_on;
    const dependsOn = Array.isArray(deps) ? deps : [];
    if (fact.parentId === requirementId || dependsOn.includes(requirementId)) out.push(fact);
  }
  return out.sort((a, b) => a.id.localeCompare(b.id));
}

// ---------------------------------------------------------------------------
// The harvest
// ---------------------------------------------------------------------------

export interface HarvestContext {
  /** Enables the domain-fact signals. */
  projectRoot?: string;
  /** Enables the code signals. */
  codeView?: PropertyCodeView | null;
}

export interface HarvestResult {
  requirementId: string;
  signals: Signal[];
  /** Targets that resolved to exactly one symbol (code signals came from these). */
  resolvedTargets: string[];
  codeAvailable: boolean;
}

/** Resolve a `path:Symbol` to exactly one symbol, or null. */
export function resolveTarget(view: PropertyCodeView, target: string): CodeSymbol | null {
  const t = parseTarget(target);
  if (!t || t.isNew) return null;
  const hits = view.findSymbols(t.filePath, t.symbol);
  return hits.length === 1 ? hits[0]! : null;
}

export function harvestSignals(slice: RequirementSlice, ctx: HarvestContext = {}): HarvestResult {
  const raw: Array<Omit<Signal, 'id'>> = [];
  const req = slice.requirement;
  const children = [...slice.criteria, ...slice.properties];
  // The depth sections (DEPTH-DOC, REQ-DEPTH-005) give one signal per rule and
  // per data field; their lines are left out of the generic number / word scan,
  // which would otherwise turn every limit into a second, weaker signal.
  const ownLines = requirementOwnProse(slice.lines, req, children).text.split(/\r?\n/);
  const depth = parseDepthSections(ownLines);
  const prose = ownLines
    .filter((_, i) => !depth.sectionLineIdx.has(i))
    .filter((l) => !/^\s*(implementations|verifies)\s*:/.test(l) && !/^\s*[-*]\s+\S+:\S+\s*$/.test(l) && !/^\s*properties\s*:/i.test(l))
    .join('\n');
  raw.push(...specSignalsFor(req.id, `${req.title}\n${prose}`));
  for (const r of depth.rules) {
    raw.push({
      key: `spec:rule:${req.id}:${r.id}`,
      source: 'rule',
      location: req.id,
      text: `${r.id}: ${r.text}`,
      suggests: ['invariant', 'total', 'model'],
    });
  }
  for (const f of depth.fields) {
    raw.push({
      key: `spec:data:${req.id}:${f.name}`,
      source: 'data',
      location: req.id,
      text: `${f.name}: ${f.type}${f.domain ? `; ${f.domain}` : ''}`,
      suggests: ['total', 'invariant', 'monotonic'],
    });
  }
  for (const c of slice.criteria) raw.push(...specSignalsFor(c.id, c.body ?? c.title));

  if (ctx.projectRoot) {
    for (const fact of linkedDomainFacts(ctx.projectRoot, req.id)) {
      raw.push({
        key: `domain:${fact.id}`,
        source: 'domain',
        location: fact.id,
        text: fact.title,
        suggests: ['invariant'],
      });
    }
  }
  const jira = (slice.document?.metadata as Record<string, unknown> | undefined)?.[`jira_issue_${req.id}`];
  if (typeof jira === 'string' && jira.trim()) {
    raw.push({ key: `jira:${jira.trim()}`, source: 'jira', location: req.id, text: jira.trim(), suggests: ['invariant'] });
  }

  const resolvedTargets: string[] = [];
  if (ctx.codeView) {
    for (const target of slice.targets) {
      const sym = resolveTarget(ctx.codeView, target);
      if (!sym) continue;
      resolvedTargets.push(target);
      raw.push(...codeSignalsFor(ctx.codeView, target, sym));
    }
  }

  const seen = new Set<string>();
  const signals: Signal[] = [];
  for (const s of raw) {
    if (seen.has(s.key)) continue;
    seen.add(s.key);
    signals.push({ id: `S${signals.length + 1}`, ...s });
  }
  return { requirementId: req.id, signals, resolvedTargets, codeAvailable: !!ctx.codeView };
}

export function formatHarvest(result: HarvestResult): string {
  const lines = [`Signals for ${result.requirementId} (${result.signals.length})${result.codeAvailable ? '' : ' — no index: code signals not harvested'}`];
  for (const s of result.signals) {
    lines.push(`${s.id}  [${s.source}] ${s.location} — ${s.text}  → ${s.suggests.join(', ')}`);
    lines.push(`    key: ${s.key}`);
  }
  return lines.join('\n');
}
