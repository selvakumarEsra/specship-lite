/**
 * The cases to test for one requirement (DEPTH-DOC, REQ-DEPTH-006).
 *
 * Derived mechanically from the requirement's `## Examples` and `## Data`, so
 * the step that writes tests is handed the spec's own values instead of
 * choosing its own: one case per worked example, four per numeric range (both
 * bounds, and just outside each), one per enum value plus one outside the set,
 * and three per length range.
 */

import { enumValues, rangesOf, toNumber, type DepthSections } from './parse';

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
