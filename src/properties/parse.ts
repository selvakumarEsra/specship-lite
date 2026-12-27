/**
 * Property block parsing (PROP-DOC, REQ-PROP-001 / REQ-PROP-002).
 *
 * A property is an id-marked bullet under `## Properties`:
 *
 *   ## Properties
 *   <!-- id: REQ-PAY-014.P1 -->
 *   - For every accepted transfer, total debits equal total credits plus the fee.
 *     kind: conservation
 *     target: src/main/java/com/bank/pay/TransferService.java:TransferService.execute
 *     inputs: amount 0.01..1e9 at 2 dp; currency in supported set; two distinct open accounts
 *     oracle: sum(debits) == sum(credits) + fee
 *     covers: A1, A3
 *
 * The extractor hands the bullet's raw lines here; this module owns the field
 * grammar so the extractor, the lint and the readiness plan read one format.
 */

import type { Spec } from '../types';

/** The fields a property bullet may carry, in the order the design lists them. */
export const PROPERTY_FIELD_KEYS = [
  'kind',
  'target',
  'inputs',
  'oracle',
  'covers',
  'tags',
  'sources',
  'model',
  'commands',
] as const;

export type PropertyFieldKey = (typeof PROPERTY_FIELD_KEYS)[number];

const FIELD_LINE = new RegExp(`^\\s*(${PROPERTY_FIELD_KEYS.join('|')})\\s*:\\s*(.*?)\\s*$`, 'i');

/** Metadata stored on a `property` spec node. List fields are pre-split. */
export interface PropertyFields {
  kind?: string;
  target?: string;
  inputs?: string;
  oracle?: string;
  /** Full criterion ids (`REQ-X.A1`), resolved from `A1` shorthand. */
  covers: string[];
  tags: string[];
  sources: string[];
  model?: string;
  commands?: string;
}

export interface ParsedPropertyBullet {
  statement: string;
  fields: PropertyFields;
}

/** `REQ-PAY-014.P2` → `REQ-PAY-014`; null when the id has no `.P<N>` suffix. */
export function parsePropertyParentId(id: string): string | null {
  const m = id.match(/^(.+)\.P\d+$/i);
  return m && m[1] ? m[1] : null;
}

/** True for the `## Properties` container heading (title only, no id). */
export function isPropertiesContainerHeading(title: string): boolean {
  return title.trim().toLowerCase() === 'properties';
}

function splitList(value: string): string[] {
  return value
    .split(/[,\s]+/)
    .map((v) => v.trim().replace(/^`|`$/g, ''))
    .filter((v) => v.length > 0);
}

/** `A1, A3` (or full ids) → full criterion ids under `requirementId`. */
export function parseCovers(value: string, requirementId: string): string[] {
  const out: string[] = [];
  for (const token of splitList(value)) {
    if (/^A\d+$/i.test(token)) out.push(`${requirementId}.A${token.slice(1)}`);
    else out.push(token);
  }
  return [...new Set(out)];
}

/**
 * Parse a property bullet. `lines[0]` is the bullet text (marker stripped);
 * the rest are its raw continuation lines. Prose before the first field line
 * continues the statement; a non-field line after a field continues that field.
 */
export function parsePropertyFields(lines: string[], requirementId: string): ParsedPropertyBullet {
  const statementParts: string[] = [];
  const raw: Partial<Record<PropertyFieldKey, string>> = {};
  let current: PropertyFieldKey | null = null;
  lines.forEach((line, i) => {
    const m = i === 0 ? null : line.match(FIELD_LINE);
    if (m && m[1]) {
      current = m[1].toLowerCase() as PropertyFieldKey;
      raw[current] = (m[2] ?? '').trim();
      return;
    }
    const text = line.trim();
    if (text === '') return;
    if (current) raw[current] = `${raw[current] ?? ''} ${text}`.trim();
    else statementParts.push(text);
  });
  const clean = (v: string | undefined) => {
    if (v === undefined) return undefined;
    const t = v.trim();
    return t.length > 0 ? t : undefined;
  };
  const fields: PropertyFields = {
    kind: clean(raw.kind)?.replace(/^`|`$/g, '').toLowerCase(),
    target: clean(raw.target)?.replace(/^`|`$/g, ''),
    inputs: clean(raw.inputs),
    oracle: clean(raw.oracle)?.replace(/^`|`$/g, ''),
    covers: raw.covers ? parseCovers(raw.covers, requirementId) : [],
    tags: raw.tags ? splitList(raw.tags).map((t) => t.toLowerCase()) : [],
    sources: raw.sources ? splitList(raw.sources) : [],
    model: clean(raw.model),
    commands: clean(raw.commands),
  };
  return { statement: statementParts.join(' ').trim(), fields };
}

export interface ParsedTarget {
  /** `new:` prefix — code not written yet; exempt from graph checks. */
  isNew: boolean;
  filePath: string;
  symbol: string;
}

/** `path:Symbol` or `new:path:Symbol`; null when malformed. */
export function parseTarget(value: string | undefined): ParsedTarget | null {
  if (!value) return null;
  let v = value.trim().replace(/^`|`$/g, '');
  let isNew = false;
  if (/^new:/i.test(v)) {
    isNew = true;
    v = v.slice(4).trim();
  }
  const idx = v.lastIndexOf(':');
  if (idx <= 0 || idx === v.length - 1) return null;
  const filePath = v.slice(0, idx).trim();
  const symbol = v.slice(idx + 1).trim();
  if (!filePath || !/^[A-Za-z0-9_$.]+$/.test(symbol) || /\s/.test(filePath)) return null;
  return { isNew, filePath, symbol };
}

/** The target's function name: the last segment of `Class.method` / `a::b`. */
export function targetFunctionName(symbol: string): string {
  const parts = symbol.replace(/::/g, '.').split('.');
  return parts[parts.length - 1] ?? symbol;
}

export interface Waiver {
  /** The written reason; empty when `properties: none` gave none. */
  reason: string;
  line?: number;
}

const WAIVER_LINE = /^\s*properties\s*:\s*none\b(.*)$/i;

function waiverReason(rest: string): string {
  return rest.replace(/^[\s—–:,;.-]+/, '').trim();
}

/**
 * A waiver line `properties: none — <reason>` inside a block of text (a
 * requirement's own prose). `startLine` is the 1-indexed line of `text`'s first
 * line, for reporting.
 */
export function parseWaiver(text: string, startLine?: number): Waiver | null {
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const m = (lines[i] ?? '').match(WAIVER_LINE);
    if (m) return { reason: waiverReason(m[1] ?? ''), line: startLine !== undefined ? startLine + i : undefined };
  }
  return null;
}

/** A frontmatter `properties:` value (`none — <reason>`) as a waiver. */
export function parseFrontmatterWaiver(value: unknown): Waiver | null {
  if (typeof value !== 'string') return null;
  const m = value.match(/^\s*none\b(.*)$/i);
  return m ? { reason: waiverReason(m[1] ?? ''), line: 1 } : null;
}

/** A property spec node's fields, read back from its metadata. */
export function propertyFieldsOf(spec: Spec): PropertyFields {
  const m = (spec.metadata ?? {}) as Partial<PropertyFields>;
  return {
    kind: m.kind,
    target: m.target,
    inputs: m.inputs,
    oracle: m.oracle,
    covers: Array.isArray(m.covers) ? m.covers : [],
    tags: Array.isArray(m.tags) ? m.tags : [],
    sources: Array.isArray(m.sources) ? m.sources : [],
    model: m.model,
    commands: m.commands,
  };
}

/** A requirement's own prose lines: its body minus id-marked bullets and their continuations. */
export function requirementOwnProse(lines: string[], req: Spec, children: Spec[]): { text: string; startLine: number } {
  const from = (req.startLine ?? 1) + 1;
  const to = req.endLine ?? lines.length;
  const covered = (n: number) =>
    children.some((c) => n >= (c.startLine ?? 0) && n <= (c.endLine ?? c.startLine ?? 0));
  const out: string[] = [];
  for (let n = from; n <= to && n <= lines.length; n++) {
    out.push(covered(n) ? '' : lines[n - 1] ?? '');
  }
  return { text: out.join('\n'), startLine: from };
}
