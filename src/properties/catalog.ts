/**
 * The property catalog (PROP-DOC, REQ-PROP-003).
 *
 * Ten kinds cover most service code. The spec author walks each criterion and
 * each target against this list instead of waiting for the word "never" to
 * appear; the ledger records one disposition per target and kind.
 */

export const PROPERTY_KINDS = [
  'round-trip',
  'idempotence',
  'conservation',
  'invariant',
  'metamorphic',
  'model',
  'monotonic',
  'total',
  'authorization',
  'stateful',
] as const;

export type PropertyKind = (typeof PROPERTY_KINDS)[number];

export interface PropertyKindInfo {
  kind: PropertyKind;
  shape: string;
  typicalUse: string;
}

export const PROPERTY_CATALOG: readonly PropertyKindInfo[] = [
  { kind: 'round-trip', shape: 'decode(encode(x)) equals x', typicalUse: 'Message mapping, serialisation, encryption' },
  { kind: 'idempotence', shape: 'Applying twice equals applying once', typicalUse: 'Retried payment instructions, upserts' },
  { kind: 'conservation', shape: 'A total is unchanged by the operation', typicalUse: 'Ledger postings, balance transfers' },
  { kind: 'invariant', shape: 'A condition holds after every call', typicalUse: 'Balance never below the limit' },
  { kind: 'metamorphic', shape: 'A known change to input gives a known change to output', typicalUse: 'Pagination, sort order, fee tiers' },
  { kind: 'model', shape: 'Output equals a simple reference implementation', typicalUse: 'Interest and fee calculators' },
  { kind: 'monotonic', shape: 'More of an input never gives less of an output', typicalUse: 'Tiered pricing, risk scores' },
  { kind: 'total', shape: 'Every input in the domain returns a valid result or a declared error', typicalUse: 'Validators, parsers' },
  { kind: 'authorization', shape: 'No input lets a role reach data outside its scope', typicalUse: 'Entitlement checks' },
  { kind: 'stateful', shape: 'A random sequence of commands keeps a model and the system in agreement', typicalUse: 'Account lifecycle, workflow states' },
];

export function isPropertyKind(value: string): value is PropertyKind {
  return (PROPERTY_KINDS as readonly string[]).includes(value);
}

/** Property-test framework per target language (design: "Property lint"). */
export type PropertyFramework = 'jqwik' | 'fast-check' | 'Hypothesis' | 'rapid' | 'unknown';

export function frameworkForPath(filePath: string): PropertyFramework {
  const p = filePath.toLowerCase();
  if (p.endsWith('.java') || p.endsWith('.kt')) return 'jqwik';
  if (/\.(ts|tsx|js|jsx|mjs|cjs)$/.test(p)) return 'fast-check';
  if (p.endsWith('.py')) return 'Hypothesis';
  if (p.endsWith('.go')) return 'rapid';
  return 'unknown';
}
