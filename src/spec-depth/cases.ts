/**
 * The cases to test for one requirement (DEPTH-DOC, REQ-DEPTH-006).
 *
 * Derived mechanically from the requirement's `## Examples` and `## Data`, so
 * the step that writes tests is handed the spec's own values instead of
 * choosing its own: one case per worked example, four per numeric range (both
 * bounds, and just outside each), one per enum value plus one outside the set,
 * and three per length range.
 */

import { enumValues, numbersIn, rangesOf, toNumber, type DepthSections } from './parse';

export interface TestCase {
  /** `<REQ>.E<n>` for an example (a test must name it); `<REQ>.B<n>` for a derived boundary case. */
  id: string;
  kind: 'example' | 'boundary' | 'enum' | 'length';
  /** The data field a derived case is about. */
  field?: string;
  text: string;
}

export function deriveCases(requirementId: string, d: DepthSections | null): TestCase[] {
  if (!d) return [];
  const out: TestCase[] = [];
  for (const e of d.examples) {
    if (!/^E\d+$/.test(e.id)) continue;
    out.push({ id: `${requirementId}.${e.id}`, kind: 'example', text: e.text });
  }
  let n = 0;
  const next = () => `${requirementId}.B${++n}`;
  for (const f of d.fields) {
    if (f.type === 'enum') {
      const values = enumValues(f);
      for (const v of values) out.push({ id: next(), kind: 'enum', field: f.name, text: `${f.name} = ${v}` });
      if (values.length > 0) {
        out.push({ id: next(), kind: 'enum', field: f.name, text: `${f.name} = a value outside {${values.join(', ')}} (must be refused)` });
      }
      continue;
    }
    const isLength = (f.type === 'string' || f.type === 'text') && /\blength\b|\bchars?\b|\bcharacters?\b/i.test(f.domain);
    for (const range of rangesOf(f)) {
      if (isLength) {
        out.push({ id: next(), kind: 'length', field: f.name, text: `${f.name} of length ${range.min} (shortest allowed)` });
        out.push({ id: next(), kind: 'length', field: f.name, text: `${f.name} of length ${range.max} (longest allowed)` });
        out.push({ id: next(), kind: 'length', field: f.name, text: `${f.name} of length ${toNumber(range.max) + 1} (one too long; must be refused)` });
        continue;
      }
      out.push({ id: next(), kind: 'boundary', field: f.name, text: `${f.name} = ${range.min} (lowest allowed)` });
      out.push({ id: next(), kind: 'boundary', field: f.name, text: `${f.name} = ${range.max} (highest allowed)` });
      out.push({ id: next(), kind: 'boundary', field: f.name, text: `${f.name} just below ${range.min} (outside the domain; must be refused)` });
      out.push({ id: next(), kind: 'boundary', field: f.name, text: `${f.name} just above ${range.max} (outside the domain; must be refused)` });
    }
  }
  return out;
}

/** The example ids (`<REQ>.E<n>`) a test must name (REQ-DEPTH-006.A4). */
export function exampleIds(requirementId: string, d: DepthSections | null): string[] {
  return deriveCases(requirementId, d).filter((c) => c.kind === 'example').map((c) => c.id);
}

/** Something the spec states and the ticket does not: a number, an error code, or which error wins (REQ-DEPTH-014). */
export interface ValueToConfirm {
  value: number | string;
  /** Where the spec states it: `rule R3`, or ``data field `balance` ``. */
  where: string;
}

/**
 * Every number in the requirement's Rules and Data that appears, by value,
 * nowhere in the ticket text. Someone chose each of them; the developer
 * confirms them before approving. 0 is never listed, and with no ticket text
 * there is nothing to compare against, so the list is empty.
 */
export function valuesToConfirm(d: DepthSections | null, ticketText: string | null | undefined): ValueToConfirm[] {
  if (!d || !ticketText || !ticketText.trim()) return [];
  const known = new Set(numbersIn(ticketText));
  const out: ValueToConfirm[] = [];
  const seen = new Set<number>();
  const take = (text: string, where: string) => {
    for (const n of numbersIn(text)) {
      if (n === 0 || known.has(n) || seen.has(n)) continue;
      seen.add(n);
      out.push({ value: n, where });
    }
  };
  for (const r of d.rules) take(r.text, `rule ${r.id}`);
  for (const f of d.fields) take(f.domain, `data field \`${f.name}\``);

  // Codes (words in capitals with an underscore) the rules name and the ticket never mentions.
  const seenCodes = new Set<string>();
  for (const r of d.rules) {
    for (const m of r.text.matchAll(CODE)) {
      const code = m[0];
      if (seenCodes.has(code) || ticketText.includes(code)) continue;
      seenCodes.add(code);
      out.push({ value: code, where: `rule ${r.id}` });
    }
  }
  // A rule about which error wins, when the ticket says nothing about order.
  if (!ORDER_IN_TICKET.test(ticketText)) {
    const rule = d.rules.find((r) => ORDER_IN_RULE.test(r.text));
    if (rule) out.push({ value: 'which error is returned when several rules are broken', where: `rule ${rule.id}` });
  }
  return out;
}

const CODE = /\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+\b/g;
const ORDER_IN_RULE =
  /\bprecedence\b|\bpriority\b|\bin this order\b|\bin the order\b|\bchecked first\b|\bfirst failing\b|\bfirst broken\b|\bmore than one rule\b|\bseveral rules\b|\bany one of\b|\bany of the\b|\bwins\b/i;
const ORDER_IN_TICKET = /\bprecedence\b|\bpriority order\b|\bin this order\b|\bin the order\b|\bchecked first\b|\bfirst failing\b|\bmore than one rule\b|\bseveral rules\b|\bwhich (error|code|reason) (wins|is returned)\b/i;

/** The plan's lines for the values to confirm; empty when there is none. */
export function formatConfirm(values: ValueToConfirm[]): string[] {
  if (values.length === 0) return [];
  return [
    'Values to confirm with the developer (stated in the spec, not in the ticket):',
    ...values.map((v) => `- ${v.value} — ${v.where}`),
    'Each of these was chosen by whoever wrote the spec, not taken from the ticket. Confirm each one, or replace it; an input with no business maximum is written `min 0`.',
  ];
}

/** The plan's "Cases to test" lines; empty when there is no case. */
export function formatCases(cases: TestCase[]): string[] {
  if (cases.length === 0) return [];
  const lines = ['Cases to test (from the spec\'s Examples and Data — use these exact values):'];
  for (const c of cases) lines.push(`- ${c.id} [${c.kind}] ${c.text}`);
  lines.push(
    'Write one NAMED test per example case with the example id (for instance REQ-X.E1) in its title. ' +
      'Cover every boundary, enum and length case in a test of the criterion that states its rule.',
  );
  return lines;
}
