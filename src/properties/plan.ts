/**
 * The property half of the evidence plan (PROP-DOC, REQ-PROP-009).
 *
 * Each property gets its framework (by the target's language), a suggested
 * test name in that language's style, and a generator for its inputs. Business
 * properties come first: they are what a product owner reads at approval 1.
 */

import type { Spec } from '../types';
import { frameworkForPath, type PropertyFramework } from './catalog';
import { parseTarget, propertyFieldsOf } from './parse';

export interface PropertyPlanLine {
  propertyId: string;
  statement: string;
  kind: string;
  target: string;
  framework: PropertyFramework;
  testName: string;
  generator: string;
  business: boolean;
}

function idParts(id: string): string[] {
  return id.split(/[^A-Za-z0-9]+/).filter(Boolean).map((p) => p.toLowerCase());
}

/** A test name for a property id in the framework's language style. */
export function propertyTestName(propertyId: string, framework: PropertyFramework): string {
  const parts = idParts(propertyId);
  const camel = parts.map((p, i) => (i === 0 ? p : p.charAt(0).toUpperCase() + p.slice(1))).join('');
  switch (framework) {
    case 'Hypothesis':
      return `test_${parts.join('_')}`;
    case 'rapid':
      return `Test${camel.charAt(0).toUpperCase()}${camel.slice(1)}`;
    default:
      return camel;
  }
}

const RANGE = /(-?\d+(?:\.\d+)?(?:e\d+)?)\s*\.\.\s*(-?\d+(?:\.\d+)?(?:e\d+)?)/i;

function isIntegerToken(t: string): boolean {
  return /^-?\d+$/.test(t);
}

/** A generator for one `inputs` clause in the framework's vocabulary. */
export function clauseGenerator(clause: string, framework: PropertyFramework): string {
  const m = clause.match(RANGE);
  if (m) {
    const [lo, hi] = [m[1]!, m[2]!];
    const ints = isIntegerToken(lo) && isIntegerToken(hi);
    switch (framework) {
      case 'jqwik':
        return ints ? `@ForAll @IntRange(min = ${lo}, max = ${hi}) int` : `@ForAll @BigRange(min = "${lo}", max = "${hi}") BigDecimal`;
      case 'fast-check':
        return ints ? `fc.integer({ min: ${lo}, max: ${hi} })` : `fc.double({ min: ${lo}, max: ${hi}, noNaN: true })`;
      case 'Hypothesis':
        return ints ? `st.integers(min_value=${lo}, max_value=${hi})` : `st.decimals(min_value="${lo}", max_value="${hi}", allow_nan=False)`;
      case 'rapid':
        return ints ? `rapid.IntRange(${lo}, ${hi})` : `rapid.Float64Range(${lo}, ${hi})`;
      default:
        return `range ${lo}..${hi}`;
    }
  }
  const set = clause.match(/\bin\s*[[{(]([^\]})]+)[\]})]/i);
  if (set) {
    const items = set[1]!.split(',').map((s) => s.trim()).filter(Boolean);
    const q = items.map((i) => JSON.stringify(i.replace(/^["']|["']$/g, ''))).join(', ');
    switch (framework) {
      case 'jqwik':
        return `Arbitraries.of(${q})`;
      case 'fast-check':
        return `fc.constantFrom(${q})`;
      case 'Hypothesis':
        return `st.sampled_from([${q}])`;
      case 'rapid':
        return `rapid.SampledFrom([]string{${q}})`;
      default:
        return `one of ${q}`;
    }
  }
  return `custom: ${clause}`;
}

export function propertyGenerator(inputs: string | undefined, framework: PropertyFramework): string {
  if (!inputs) return 'none (inputs missing)';
  return inputs
    .split(';')
    .map((c) => c.trim())
    .filter(Boolean)
    .map((c) => clauseGenerator(c, framework))
    .join('; ');
}

export function propertyPlan(properties: Spec[]): PropertyPlanLine[] {
  const lines = properties.map((p) => {
    const f = propertyFieldsOf(p);
    const target = parseTarget(f.target);
    const framework = target ? frameworkForPath(target.filePath) : 'unknown';
    return {
      propertyId: p.id,
      statement: p.title,
      kind: f.kind ?? 'unknown',
      target: f.target ?? '',
      framework,
      testName: propertyTestName(p.id, framework),
      generator: propertyGenerator(f.inputs, framework),
      business: f.tags.includes('business'),
    };
  });
  // Business first, otherwise declaration order (stable sort).
  return lines.map((l, i) => ({ l, i })).sort((a, b) => Number(b.l.business) - Number(a.l.business) || a.i - b.i).map((x) => x.l);
}
