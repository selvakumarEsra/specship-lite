/**
 * The property ledger (PROP-DOC, REQ-PROP-007).
 *
 * Completeness comes from the ledger, not from the prompt. Every criterion,
 * every target against every catalog kind, and every harvested signal gets one
 * disposition; the lint fails while any row is empty. One YAML file per
 * requirement, at `specs/ledgers/<REQ-ID>.yaml`:
 *
 *   requirement: REQ-PAY-014
 *   criteria:
 *     A1: PROPERTY P1
 *     A2: EXAMPLE — one fixed cut-off date
 *   targets:
 *     src/pay/TransferService.java:TransferService.execute:
 *       round-trip: DOES NOT APPLY — no inverse operation
 *       conservation: APPLIES P1
 *       ...
 *   signals:
 *     "spec:word:REQ-PAY-014.A1:never": COVERED BY P1
 *   critic:
 *     - free-form notes from the critic pass (not checked)
 */

import { reasonIsEmpty } from '../spec-depth/parse';
import * as fs from 'fs';
import * as path from 'path';
import * as YAML from 'yaml';
import { PROPERTY_KINDS } from './catalog';
import type { Signal } from './harvest';

export const LEDGER_DIR = path.join('specs', 'ledgers');

export function ledgerPath(projectRoot: string, requirementId: string): string {
  return path.join(projectRoot, LEDGER_DIR, `${requirementId}.yaml`);
}

export interface LedgerDoc {
  requirement?: string;
  criteria?: Record<string, unknown>;
  targets?: Record<string, Record<string, unknown> | null>;
  signals?: Record<string, unknown>;
  critic?: unknown;
  [extra: string]: unknown;
}

export interface LoadedLedger {
  path: string;
  /** Null when the file does not exist. */
  doc: LedgerDoc | null;
  /** Set when the file exists but is not a YAML mapping. */
  parseError?: string;
}

export function loadLedger(projectRoot: string, requirementId: string): LoadedLedger {
  const p = ledgerPath(projectRoot, requirementId);
  let text: string;
  try {
    text = fs.readFileSync(p, 'utf-8');
  } catch {
    return { path: p, doc: null };
  }
  try {
    const doc = YAML.parse(text) as unknown;
    if (doc === null || doc === undefined) return { path: p, doc: {} };
    if (typeof doc !== 'object' || Array.isArray(doc)) {
      return { path: p, doc: null, parseError: 'not a YAML mapping' };
    }
    return { path: p, doc: doc as LedgerDoc };
  } catch (err) {
    return { path: p, doc: null, parseError: err instanceof Error ? err.message.split('\n')[0]! : String(err) };
  }
}

/** The rows a requirement's ledger must disposition. */
export interface LedgerRequirement {
  requirementId: string;
  /** Full criterion ids. */
  criteria: string[];
  /** `path:Symbol` targets. */
  targets: string[];
  signals: Signal[];
  /** Full property ids the requirement declares. */
  propertyIds: string[];
  /** Refuse a "not applicable" or EXAMPLE row with no specific reason (`depth: full`, REQ-DEPTH-008). */
  strictReasons?: boolean;
}

const VERB = /^(PROPERTY|APPLIES|COVERED BY|EXAMPLE|NOT APPLICABLE|DOES NOT APPLY)\b\s*[—–:-]?\s*([\s\S]*)$/i;

/** Why a disposition is not acceptable, or null when it is. */
export function dispositionProblem(value: unknown, requirementId: string, propertyIds: Set<string>, strictReasons = false): string | null {
  if (value === null || value === undefined) return 'empty';
  const text = String(value).trim();
  if (text === '') return 'empty';
  const m = text.match(VERB);
  if (!m) return `unknown disposition "${text.slice(0, 40)}"`;
  const verb = (m[1] ?? '').toUpperCase();
  const rest = (m[2] ?? '').trim();
  if (verb === 'NOT APPLICABLE' || verb === 'DOES NOT APPLY') {
    if (rest.length === 0) return `${verb} with no reason`;
    return strictReasons && reasonIsEmpty(rest) ? `${verb} needs a specific reason, not "${rest.slice(0, 30)}"` : null;
  }
  if (verb === 'EXAMPLE') {
    // Under `depth: full` an EXAMPLE row says why one example is enough (REQ-DEPTH-008).
    return strictReasons && reasonIsEmpty(rest) ? `EXAMPLE needs a specific reason${rest ? `, not "${rest.slice(0, 30)}"` : ''}` : null;
  }
  // PROPERTY / APPLIES / COVERED BY must name a property the requirement declares.
  const refs = [...rest.matchAll(/\b(?:[A-Z][A-Z0-9-]*\.)?P(\d+)\b/g)].map((r) => `${requirementId}.P${r[1]}`);
  if (refs.length === 0) return `${verb} names no declared property`;
  const unknown = refs.filter((r) => !propertyIds.has(r));
  if (unknown.length > 0) return `${verb} names ${unknown.map((u) => u.slice(requirementId.length + 1)).join(', ')}, which ${unknown.length === 1 ? 'is' : 'are'} not declared`;
  return null;
}

function lookupCriterion(rows: Record<string, unknown> | undefined, fullId: string, requirementId: string): unknown {
  if (!rows) return undefined;
  const short = fullId.startsWith(`${requirementId}.`) ? fullId.slice(requirementId.length + 1) : fullId;
  return rows[short] ?? rows[fullId];
}

export interface LedgerCheck {
  /** Rows with no entry, as `criteria/A1`, `targets/<t>/<kind>`, `signals/<key>`. */
  missing: string[];
  /** Rows whose entry is unacceptable, with the reason. */
  invalid: Array<{ row: string; problem: string }>;
  parseError?: string;
  fileMissing: boolean;
}

export function checkLedger(req: LedgerRequirement, loaded: LoadedLedger): LedgerCheck {
  const out: LedgerCheck = { missing: [], invalid: [], fileMissing: false };
  if (loaded.parseError) {
    out.parseError = loaded.parseError;
    return out;
  }
  if (!loaded.doc) out.fileMissing = true;
  const doc = loaded.doc ?? {};
  const props = new Set(req.propertyIds);
  const check = (row: string, value: unknown, present: boolean) => {
    if (!present) {
      out.missing.push(row);
      return;
    }
    const problem = dispositionProblem(value, req.requirementId, props, req.strictReasons === true);
    if (problem) out.invalid.push({ row, problem });
  };
  const criteria = (doc.criteria ?? undefined) as Record<string, unknown> | undefined;
  for (const c of req.criteria) {
    const short = c.slice(req.requirementId.length + 1);
    const v = lookupCriterion(criteria, c, req.requirementId);
    const present = !!criteria && (short in criteria || c in criteria);
    check(`criteria/${short}`, v, present);
  }
  const targets = (doc.targets ?? undefined) as Record<string, Record<string, unknown> | null> | undefined;
  for (const t of req.targets) {
    const row = targets?.[t] ?? undefined;
    for (const kind of PROPERTY_KINDS) {
      const present = !!row && typeof row === 'object' && kind in row;
      check(`targets/${t}/${kind}`, present ? row![kind] : undefined, present);
    }
  }
  const signals = (doc.signals ?? undefined) as Record<string, unknown> | undefined;
  for (const s of req.signals) {
    const present = !!signals && s.key in signals;
    check(`signals/${s.key}`, present ? signals![s.key] : undefined, present);
  }
  return out;
}

/**
 * A ledger with every required row, keeping each disposition already written
 * and every row the author added (REQ-PROP-007.A4). New rows are empty strings,
 * which the lint reports until they are filled.
 */
export function ledgerSkeleton(req: LedgerRequirement, existing: LedgerDoc | null): LedgerDoc {
  const prev = existing ?? {};
  const out: LedgerDoc = { ...prev, requirement: req.requirementId };
  const criteria: Record<string, unknown> = { ...((prev.criteria as Record<string, unknown>) ?? {}) };
  for (const c of req.criteria) {
    const short = c.slice(req.requirementId.length + 1);
    if (!(short in criteria) && !(c in criteria)) criteria[short] = '';
  }
  const targets: Record<string, Record<string, unknown>> = {};
  for (const [k, v] of Object.entries((prev.targets as Record<string, Record<string, unknown> | null>) ?? {})) {
    targets[k] = { ...(v ?? {}) };
  }
  for (const t of req.targets) {
    const row = (targets[t] ??= {});
    for (const kind of PROPERTY_KINDS) if (!(kind in row)) row[kind] = '';
  }
  const signals: Record<string, unknown> = { ...((prev.signals as Record<string, unknown>) ?? {}) };
  for (const s of req.signals) if (!(s.key in signals)) signals[s.key] = '';
  out.criteria = criteria;
  out.targets = targets;
  out.signals = signals;
  return out;
}

/**
 * Fill the empty rows the spec already answers (REQ-DEPTH-013). `derived` maps
 * a row (`criteria/A1`, `targets/<target>/<kind>`, `signals/<key>`) to its
 * disposition. A row that holds text is never changed.
 */
export function prefillLedger(doc: LedgerDoc, derived: Record<string, string>): { doc: LedgerDoc; filled: number } {
  let filled = 0;
  const empty = (v: unknown) => v === undefined || v === null || String(v).trim() === '';
  const criteria = (doc.criteria ?? {}) as Record<string, unknown>;
  const targets = (doc.targets ?? {}) as Record<string, Record<string, unknown>>;
  const signals = (doc.signals ?? {}) as Record<string, unknown>;
  for (const [row, disposition] of Object.entries(derived)) {
    if (row.startsWith('criteria/')) {
      const key = row.slice('criteria/'.length);
      if (key in criteria && empty(criteria[key])) {
        criteria[key] = disposition;
        filled++;
      }
    } else if (row.startsWith('targets/')) {
      const rest = row.slice('targets/'.length);
      const at = rest.lastIndexOf('/');
      const target = rest.slice(0, at);
      const kind = rest.slice(at + 1);
      const t = targets[target];
      if (t && kind in t && empty(t[kind])) {
        t[kind] = disposition;
        filled++;
      }
    } else if (row.startsWith('signals/')) {
      const key = row.slice('signals/'.length);
      if (key in signals && empty(signals[key])) {
        signals[key] = disposition;
        filled++;
      }
    }
  }
  return { doc, filled };
}

export function writeLedger(projectRoot: string, requirementId: string, doc: LedgerDoc): string {
  const p = ledgerPath(projectRoot, requirementId);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, YAML.stringify(doc, { lineWidth: 0 }), 'utf-8');
  return p;
}
