/**
 * The depth sections of a requirement (DEPTH-DOC, REQ-DEPTH-001).
 *
 * A requirement may carry `## Intent`, `## Rules`, `## Data` and `## Examples`
 * beside `## Acceptance` and `## Properties`. Their headings need no id and
 * their bullets are plain bullets in the requirement's own prose, so nothing
 * here touches the spec graph: this module only reads text.
 *
 * Bullet shapes:
 *   Intent    - <key>: <text>            keys: actor, trigger, outcome, out of scope
 *   Rules     - R<n>: <text>
 *   Data      - <name>: <type>; <domain>; <notes>     or   - none — <reason>
 *   Examples  - E<n> (R<n>, …): given <…>; when <…>; then <…>
 * A criterion cites rules with a `(rules: R1, R2)` tag.
 */

import type { Spec } from '../types';
import type { SpecExtractionResult } from '../extraction/specs/types';

export type DepthSectionName = 'intent' | 'rules' | 'data' | 'examples';

const SECTION_NAMES: ReadonlySet<string> = new Set(['intent', 'rules', 'data', 'examples']);

/** True for an id-less `## Intent` / `## Rules` / `## Data` / `## Examples` heading (REQ-DEPTH-001.A1). */
export function isDepthContainerHeading(title: string): boolean {
  return SECTION_NAMES.has(title.trim().toLowerCase());
}

export const INTENT_KEYS = ['actor', 'trigger', 'outcome', 'out of scope'] as const;

export interface DepthRule {
  id: string; // R1
  text: string;
  line: number;
}

export interface DataField {
  name: string;
  /** First word of the first `;` part, lower-cased. */
  type: string;
  /** Everything after the type, `;`-joined. */
  domain: string;
  raw: string;
  line: number;
}

export interface DepthExample {
  id: string; // E1
  rules: string[];
  given: string;
  when: string;
  then: string;
  text: string;
  line: number;
  /** No rule in brackets, or one of given / when / then is missing. */
  malformed: boolean;
}

export interface MalformedBullet {
  section: DepthSectionName;
  line: number;
  text: string;
}

/** `examples only: R2, R5 — <reason>`: rules that worked examples cover, with the reason (REQ-DEPTH-008). */
export interface ExamplesOnly {
  rules: string[];
  reason: string;
  line: number;
}

const EXAMPLES_ONLY = /^examples only\s*:\s*(.*)$/i;

/** The `examples only:` line of a requirement's own prose, or null. */
export function parseExamplesOnly(lines: string[], firstLine = 1): ExamplesOnly | null {
  for (let i = 0; i < lines.length; i++) {
    const m = (lines[i] ?? '').match(EXAMPLES_ONLY);
    if (!m) continue;
    const parts = (m[1] ?? '').split(/\s+(?:—|–|-)\s+|\s*(?:—|–)\s*/);
    const rules = [...new Set([...(parts[0] ?? '').matchAll(/\bR(\d+)\b/gi)].map((r) => `R${r[1]}`))];
    return { rules, reason: parts.slice(1).join(' — ').trim(), line: firstLine + i };
  }
  return null;
}

/**
 * A rule's own values (REQ-DEPTH-008): its numbers other than 0, its codes
 * (capitals with an underscore) and its backticked values.
 */
export function ruleValues(ruleText: string): { numbers: number[]; literals: string[] } {
  const literals = new Set<string>();
  for (const m of ruleText.matchAll(/`([^`]+)`/g)) literals.add(m[1]!.trim());
  const bare = ruleText.replace(/`[^`]*`/g, ' ');
  for (const m of bare.matchAll(/\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+\b/g)) literals.add(m[0]);
  const numbers = [...new Set(numbersIn(ruleText).filter((n) => n !== 0))];
  return { numbers, literals: [...literals].filter(Boolean) };
}

/**
 * True when a property's text speaks about a rule: it holds one of the rule's
 * own values. A rule with no value of its own cannot be checked this way, so
 * any property speaks about it.
 */
export function propertySpeaksAbout(ruleText: string, propertyText: string): boolean {
  const { numbers, literals } = ruleValues(ruleText);
  if (numbers.length === 0 && literals.length === 0) return true;
  if (literals.some((l) => propertyText.includes(l))) return true;
  const present = new Set(numbersIn(propertyText));
  return numbers.some((n) => present.has(n));
}

const REFUSAL_WORD = /refus|reject|\berror|\bcode\b|\breason\b|\bfail|denied|declin/i;
export const PRECEDENCE =
  /\bprecedence\b|\bpriority\b|\bin this order\b|\bin the order\b|\bchecked first\b|\bfirst failing\b|\bfirst broken\b|\bmore than one rule\b|\bseveral rules\b|\bany one of\b|\bany of the\b|\bwins\b/i;

/** The distinct refusal codes a requirement's rules name (REQ-DEPTH-010). */
export function refusalCodes(rules: Array<{ text: string }>): string[] {
  const out = new Set<string>();
  for (const r of rules) {
    if (!REFUSAL_WORD.test(r.text)) continue;
    for (const m of r.text.matchAll(/\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+\b/g)) out.add(m[0]);
  }
  return [...out];
}


/**
 * True when a property proves a rule (REQ-DEPTH-008 / REQ-DEPTH-016). A rule
 * with exactly one refusal code is proved only by a property about that code
 * alone; any other rule by a property that holds one of the rule's own values.
 */
export function propertyProvesRule(ruleText: string, propertyText: string, allCodes: string[]): boolean {
  const own = PRECEDENCE.test(ruleText) ? [] : refusalCodes([{ text: ruleText }]);
  if (own.length === 1) {
    return propertyText.includes(own[0]!) && !allCodes.some((c) => c !== own[0] && propertyText.includes(c));
  }
  return propertySpeaksAbout(ruleText, propertyText);
}

/** True when a written reason says nothing: under three words, or a stock phrase. */
export function reasonIsEmpty(reason: string): boolean {
  const text = (reason ?? '').trim().replace(/[.\s]+$/, '');
  if (/^(not applicable|n\/?a|none|no reason|obvious|trivial|see above|same|example|examples)$/i.test(text)) return true;
  return text.split(/\s+/).filter(Boolean).length < 3;
}

export interface DepthSections {
  present: Record<DepthSectionName, boolean>;
  intent: Map<string, string>;
  rules: DepthRule[];
  fields: DataField[];
  /** Reason of a `- none — <reason>` data bullet. */
  dataWaiver: string | null;
  examples: DepthExample[];
  malformed: MalformedBullet[];
  /** 0-based indexes, into the lines given, of every line inside a depth section. */
  sectionLineIdx: Set<number>;
  /** The requirement's `examples only:` line, when it has one. */
  examplesOnly: ExamplesOnly | null;
}

const HEADING = /^#{1,6}\s+(.+?)\s*$/;
const BULLET = /^\s*[-*]\s+(.*)$/;
const BLOCK_KEYWORD = /^(implementations|verifies|properties)\s*:/i;
const INTENT_ALIAS: Record<string, string> = {
  'out-of-scope': 'out of scope',
  'non-goals': 'out of scope',
  'non-goal': 'out of scope',
  'not in scope': 'out of scope',
  actors: 'actor',
  triggers: 'trigger',
  outcomes: 'outcome',
};

/**
 * Parse the depth sections out of a requirement's own prose. `firstLine` is
 * the 1-based file line of `lines[0]`, so findings can point at the file.
 */
export function parseDepthSections(lines: string[], firstLine = 1): DepthSections {
  const out: DepthSections = {
    present: { intent: false, rules: false, data: false, examples: false },
    intent: new Map(),
    rules: [],
    fields: [],
    dataWaiver: null,
    examples: [],
    malformed: [],
    sectionLineIdx: new Set(),
    examplesOnly: parseExamplesOnly(lines, firstLine),
  };
  let section: DepthSectionName | null = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? '';
    const h = line.match(HEADING);
    if (h) {
      const name = (h[1] ?? '').trim().toLowerCase();
      section = SECTION_NAMES.has(name) ? (name as DepthSectionName) : null;
      if (section) {
        out.present[section] = true;
        out.sectionLineIdx.add(i);
      }
      continue;
    }
    if (!section) continue;
    if (BLOCK_KEYWORD.test(line)) {
      section = null;
      continue;
    }
    out.sectionLineIdx.add(i);
    const b = line.match(BULLET);
    if (!b) continue;
    // A bullet runs over its indented continuation lines.
    let text = (b[1] ?? '').trim();
    let j = i + 1;
    for (; j < lines.length; j++) {
      const cont = lines[j] ?? '';
      if (cont.trim() === '' || BULLET.test(cont) || HEADING.test(cont) || BLOCK_KEYWORD.test(cont) || !/^\s/.test(cont)) break;
      text += ` ${cont.trim()}`;
      out.sectionLineIdx.add(j);
    }
    const lineNo = firstLine + i;
    i = j - 1;
    addBullet(out, section, text, lineNo);
  }
  return out;
}

function addBullet(out: DepthSections, section: DepthSectionName, text: string, line: number): void {
  if (section === 'intent') {
    const m = text.match(/^([A-Za-z][A-Za-z -]*?)\s*:\s*(\S.*)$/);
    if (!m) {
      out.malformed.push({ section, line, text });
      return;
    }
    const key = m[1]!.trim().toLowerCase();
    out.intent.set(INTENT_ALIAS[key] ?? key, m[2]!.trim());
    return;
  }
  if (section === 'rules') {
    const m = text.match(/^R(\d+)\s*:\s*(\S.*)$/i);
    if (!m) {
      out.malformed.push({ section, line, text });
      return;
    }
    out.rules.push({ id: `R${m[1]}`, text: m[2]!.trim(), line });
    return;
  }
  if (section === 'data') {
    const none = text.match(/^none\s*(?:—|–|-|:)\s*(\S.*)$/i);
    if (none) {
      out.dataWaiver = none[1]!.trim();
      return;
    }
    const m = text.match(/^([A-Za-z_][\w .-]*?)\s*:\s*(\S.*)$/);
    if (!m) {
      out.malformed.push({ section, line, text });
      return;
    }
    const parts = m[2]!.split(';').map((p) => p.trim()).filter(Boolean);
    const first = parts[0] ?? '';
    const type = (first.split(/\s+/)[0] ?? '').toLowerCase().replace(/[^a-z]/g, '');
    const restOfFirst = first.split(/\s+/).slice(1).join(' ');
    out.fields.push({
      name: m[1]!.trim(),
      type,
      domain: [restOfFirst, ...parts.slice(1)].filter(Boolean).join('; '),
      raw: text,
      line,
    });
    return;
  }
  // examples
  const m = text.match(/^E(\d+)\s*(?:\(([^)]*)\))?\s*:\s*(\S.*)$/i);
  if (!m) {
    out.malformed.push({ section, line, text });
    out.examples.push({ id: `E?${out.examples.length + 1}`, rules: [], given: '', when: '', then: '', text, line, malformed: true });
    return;
  }
  const rules = [...(m[2] ?? '').matchAll(/\bR(\d+)\b/gi)].map((r) => `R${r[1]}`);
  const body = m[3]!.trim();
  const gwt = body.match(/\bgiven\b([\s\S]*?)\bwhen\b([\s\S]*?)\bthen\b([\s\S]*)$/i);
  const clean = (s: string) => s.replace(/^[\s:;,]+|[\s;,]+$/g, '');
  out.examples.push({
    id: `E${m[1]}`,
    rules,
    given: gwt ? clean(gwt[1]!) : '',
    when: gwt ? clean(gwt[2]!) : '',
    then: gwt ? clean(gwt[3]!) : '',
    text: body,
    line,
    malformed: rules.length === 0 || !gwt || !clean(gwt[1]!) || !clean(gwt[2]!) || !clean(gwt[3]!),
  });
}

const RULES_TAG = /\(\s*rules?\s*:\s*([^)]*)\)/gi;

/** Blank out inline code, keeping every other character in place. */
function maskCode(text: string): string {
  return text.replace(/`[^`]*`/g, (m) => ' '.repeat(m.length));
}

/** The criterion's own tag: the last `(rules: …)` outside backticks. A quoted tag is prose. */
function ownRulesTag(criterionText: string): RegExpMatchArray | null {
  const all = [...maskCode(criterionText ?? '').matchAll(RULES_TAG)];
  return all.length > 0 ? all[all.length - 1]! : null;
}

/** The rules a criterion cites in its `(rules: R1, R2)` tag (REQ-DEPTH-001.A4). */
export function citedRules(criterionText: string): string[] {
  const m = ownRulesTag(criterionText);
  if (!m) return [];
  return [...new Set([...(m[1] ?? '').matchAll(/\bR(\d+)\b/gi)].map((r) => `R${r[1]}`))];
}

/** A criterion's text without its `(rules: …)` tag. */
export function withoutRulesTag(criterionText: string): string {
  const m = ownRulesTag(criterionText);
  if (!m || m.index === undefined) return criterionText ?? '';
  return `${criterionText.slice(0, m.index)} ${criterionText.slice(m.index + m[0].length)}`;
}

export interface DepthDeclaration {
  kind: 'full' | 'legacy' | 'none' | 'invalid';
  /** The reason after `legacy —`, or the raw value when invalid. */
  detail: string;
  /** 1-based line of the `depth:` key, when present. */
  line?: number;
}

/** Read the frontmatter `depth` key straight from the source (REQ-DEPTH-002). */
export function depthDeclaration(source: string): DepthDeclaration {
  const lines = source.split(/\r?\n/);
  if ((lines[0] ?? '').trim() !== '---') return { kind: 'none', detail: '' };
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i] ?? '';
    if (line.trim() === '---') break;
    const m = line.match(/^depth\s*:\s*(.*)$/i);
    if (!m) continue;
    const value = (m[1] ?? '').trim().replace(/^["']|["']$/g, '');
    if (/^full$/i.test(value)) return { kind: 'full', detail: '', line: i + 1 };
    const legacy = value.match(/^legacy\s*(?:—|–|-|:)\s*(\S.*)$/i);
    if (legacy) return { kind: 'legacy', detail: legacy[1]!.trim(), line: i + 1 };
    return { kind: 'invalid', detail: value, line: i + 1 };
  }
  return { kind: 'none', detail: '' };
}

/** The requirement's own lines (children blanked) and the file line of the first. */
function ownLines(lines: string[], req: Spec, children: Spec[]): { lines: string[]; firstLine: number } {
  const from = (req.startLine ?? 1) + 1;
  const to = Math.min(req.endLine ?? lines.length, lines.length);
  const covered = (n: number) => children.some((c) => n >= (c.startLine ?? 0) && n <= (c.endLine ?? c.startLine ?? 0));
  const out: string[] = [];
  for (let n = from; n <= to; n++) out.push(covered(n) ? '' : lines[n - 1] ?? '');
  return { lines: out, firstLine: from };
}

/** The depth sections of one requirement of a parsed spec file, or null when it is not there. */
export function requirementDepth(result: SpecExtractionResult, source: string, requirementId: string): DepthSections | null {
  const req = result.specs.find((s) => s.id === requirementId && s.kind === 'requirement');
  if (!req) return null;
  const children = result.specs.filter((s) => s.parentId === requirementId && s.id !== requirementId);
  const own = ownLines(source.split(/\r?\n/), req, children);
  return parseDepthSections(own.lines, own.firstLine);
}

// ---------------------------------------------------------------------------
// Numbers and ranges
// ---------------------------------------------------------------------------

const NUM = '-?(?:\\d{1,3}(?:,\\d{3})+|\\d+)(?:\\.\\d+)?(?:e[+-]?\\d+)?';
const RANGE = new RegExp(`(${NUM})\\s*\\.\\.\\s*(${NUM})`, 'gi');
// Not inside a word, and not the fraction of a decimal (`0.01`); the upper bound of `0..999999` is a number.
const NUMBER_IN_TEXT = new RegExp(`(?<!\\w)(?<!\\d\\.)${NUM}`, 'gi');

export function toNumber(literal: string): number {
  return Number(literal.replace(/,/g, ''));
}

export interface NumericRange {
  min: string;
  max: string;
}

/** Every `a..b` range written in a data field's domain, literals kept as written. */
export function rangesOf(field: DataField): NumericRange[] {
  const out: NumericRange[] = [];
  for (const m of field.domain.matchAll(RANGE)) {
    if (Number.isFinite(toNumber(m[1]!)) && Number.isFinite(toNumber(m[2]!))) out.push({ min: m[1]!, max: m[2]! });
  }
  return out;
}

/** The values of an enum field: the `a | b | c` part of its domain. */
export function enumValues(field: DataField): string[] {
  const first = field.domain.split(';')[0] ?? '';
  return first.split('|').map((v) => v.trim()).filter(Boolean);
}

/** Every number written in `text`, by value. Spec ids, rule tags and E/R/A/P labels are not numbers. */
export function numbersIn(text: string): number[] {
  const clean = text
    .replace(RULES_TAG, ' ')
    .replace(/\b[A-Z][A-Z0-9]*(?:-[A-Z0-9]+)+(?:\.[AEPR]\d+)?\b/g, ' ')
    .replace(/\b[AEPR]\d+\b/g, ' ');
  const out: number[] = [];
  for (const m of clean.matchAll(NUMBER_IN_TEXT)) {
    const n = toNumber(m[0]);
    if (Number.isFinite(n)) out.push(n);
  }
  return out;
}
