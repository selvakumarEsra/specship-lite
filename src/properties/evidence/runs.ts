/**
 * Property run records (PEVID-DOC, REQ-PEVID-001).
 *
 * Each property library reports a run differently. These readers turn the
 * standard output of each into one record: tries, discards, seed, whether it
 * failed, the shrunk counterexample and the shrink count.
 *
 *   fast-check  the JSONL the generated setup file appends (fast-check-setup.ts)
 *   jqwik       the report block in a Surefire JUnit XML `<system-out>`
 *   Hypothesis  the failure text in pytest's JUnit XML, plus the
 *               `--hypothesis-show-statistics` terminal output
 *   rapid       the `[rapid]` lines in `go test -json` output events
 */
import type { PropertyFramework } from '../catalog';
import { propertyTestName } from '../plan';
import { findAll, parseXml, type XmlElement } from './xml';

export interface PropertyRunRecord {
  /** The test's title or name as the tool reports it. */
  test: string;
  /** The test file, when the tool names one. */
  file?: string;
  framework: PropertyFramework;
  /** Inputs the property was checked against (null when the tool does not say). */
  tries: number | null;
  /** Inputs generated and then discarded by an assumption (null = not reported). */
  discards: number | null;
  seed: string | null;
  /** Replay path or token (fast-check path, Hypothesis reproduce_failure blob). */
  path?: string | null;
  failed: boolean;
  /** The shrunk counterexample, as the tool prints it. */
  counterexample?: string | null;
  shrinks?: number | null;
  /** The failure message, when the run failed. */
  error?: string;
  /** Declared numeric boundaries and those generated (fast-check only). */
  boundaries?: { declared: number[]; produced: number[] };
}

// ---------------------------------------------------------------------------
// Attribution
// ---------------------------------------------------------------------------

function containsToken(haystack: string, needle: string): boolean {
  const h = haystack.toLowerCase();
  const n = needle.toLowerCase();
  if (!n) return false;
  let i = h.indexOf(n);
  while (i !== -1) {
    const next = h.charAt(i + n.length);
    if (!/[0-9]/.test(next)) return true;
    i = h.indexOf(n, i + 1);
  }
  return false;
}

/**
 * Is `testName` the test of `propertyId`? (REQ-PEVID-001.A5) — the name holds
 * the property id or the planned test name, ignoring case, and is not merely a
 * prefix of a longer id (`.P1` vs `.P10`).
 */
export function testMatchesProperty(testName: string, propertyId: string, framework: PropertyFramework): boolean {
  if (containsToken(testName, propertyId)) return true;
  const planned = new Set<string>([propertyTestName(propertyId, framework)]);
  for (const fw of ['fast-check', 'jqwik', 'Hypothesis', 'rapid'] as PropertyFramework[]) planned.add(propertyTestName(propertyId, fw));
  for (const name of planned) if (containsToken(testName, name)) return true;
  return false;
}

// ---------------------------------------------------------------------------
// fast-check
// ---------------------------------------------------------------------------

/** Read the JSONL the generated fast-check setup appends (one record per `fc.assert`). */
export function readFastCheckLog(raw: string): PropertyRunRecord[] {
  const out: PropertyRunRecord[] = [];
  for (const line of raw.split(/\r?\n/)) {
    const t = line.trim();
    if (!t) continue;
    let v: Record<string, unknown>;
    try {
      v = JSON.parse(t) as Record<string, unknown>;
    } catch {
      continue;
    }
    if (typeof v.test !== 'string') continue;
    const num = (x: unknown): number | null => (typeof x === 'number' && Number.isFinite(x) ? x : null);
    const b = v.boundaries as { declared?: unknown; produced?: unknown } | undefined;
    out.push({
      test: v.test,
      ...(typeof v.file === 'string' ? { file: v.file } : {}),
      framework: 'fast-check',
      tries: num(v.tries),
      discards: num(v.discards),
      seed: v.seed === undefined || v.seed === null ? null : String(v.seed),
      path: typeof v.path === 'string' ? v.path : null,
      failed: v.failed === true,
      counterexample: typeof v.counterexample === 'string' ? v.counterexample : null,
      shrinks: num(v.shrinks),
      ...(typeof v.error === 'string' ? { error: v.error } : {}),
      ...(b && Array.isArray(b.declared) && Array.isArray(b.produced)
        ? { boundaries: { declared: b.declared.filter((x): x is number => typeof x === 'number'), produced: b.produced.filter((x): x is number => typeof x === 'number') } }
        : {}),
    });
  }
  return out;
}

// ---------------------------------------------------------------------------
// JUnit XML helpers (jqwik, Hypothesis)
// ---------------------------------------------------------------------------

interface JunitCase {
  name: string;
  classname: string;
  file?: string;
  failed: boolean;
  skipped: boolean;
  failureText: string;
  systemOut: string;
}

function junitCases(raw: string, origin: string): JunitCase[] {
  const root = parseXml(raw, origin);
  if (root.name !== 'testsuite' && root.name !== 'testsuites') throw new Error(`${origin}: not a JUnit XML report`);
  const cases: JunitCase[] = [];
  for (const tc of findAll(root, 'testcase')) {
    const failure = tc.children.find((c) => c.name === 'failure' || c.name === 'error');
    const textOf = (el: XmlElement | undefined): string => (el ? `${el.attrs.message ?? ''}\n${el.text}` : '');
    const out = tc.children.filter((c) => c.name === 'system-out' || c.name === 'system-err').map((c) => c.text).join('\n');
    cases.push({
      name: tc.attrs.name ?? '',
      classname: tc.attrs.classname ?? '',
      ...(tc.attrs.file ? { file: tc.attrs.file } : {}),
      failed: failure !== undefined,
      skipped: tc.children.some((c) => c.name === 'skipped'),
      failureText: textOf(failure),
      systemOut: out,
    });
  }
  return cases;
}

const firstInt = (text: string, re: RegExp): number | null => {
  const m = text.match(re);
  return m ? Number(m[1]) : null;
};

// ---------------------------------------------------------------------------
// jqwik
// ---------------------------------------------------------------------------

/** The `name: value` lines of a jqwik sample block that starts at `heading`. */
function jqwikSample(text: string, heading: RegExp): string | null {
  const lines = text.split(/\r?\n/);
  const at = lines.findIndex((l) => heading.test(l));
  if (at === -1) return null;
  const vals: string[] = [];
  for (let i = at + 1; i < lines.length; i++) {
    const l = lines[i] ?? '';
    if (/^\s*-{3,}\s*$/.test(l)) continue;
    const m = l.match(/^\s+([\w$]+)\s*:\s*(.*)$/);
    if (!m) {
      if (vals.length > 0 || l.trim() !== '') break;
      continue;
    }
    vals.push(`${m[1]}=${m[2]!.trim()}`);
  }
  return vals.length ? vals.join(', ') : null;
}

/** jqwik runs from a Surefire JUnit XML report (REQ-PEVID-001.A2). */
export function jqwikRunsFromJunit(raw: string, origin = 'report'): PropertyRunRecord[] {
  const out: PropertyRunRecord[] = [];
  for (const c of junitCases(raw, origin)) {
    const text = `${c.systemOut}\n${c.failureText}`;
    const tries = firstInt(text, /\btries\s*=\s*(\d+)/);
    if (tries === null || c.skipped) continue; // not a jqwik property case
    const checks = firstInt(text, /\bchecks\s*=\s*(\d+)/);
    const seed = text.match(/\bseed\s*=\s*(-?\d+)/)?.[1] ?? null;
    const shrinks = firstInt(text, /Shrunk Sample \((\d+) steps?\)/);
    const counterexample = c.failed
      ? jqwikSample(text, /Shrunk Sample \(/) ??
        jqwikSample(text, /^\s*Sample\s*$/) ??
        text.match(/failed with sample (\{[^\n]*\})/)?.[1] ??
        null
      : null;
    out.push({
      test: c.name,
      ...(c.classname ? { file: c.classname } : {}),
      framework: 'jqwik',
      tries,
      discards: checks !== null ? Math.max(0, tries - checks) : null,
      seed,
      failed: c.failed,
      counterexample,
      shrinks,
      ...(c.failed ? { error: c.failureText.trim().split('\n')[0] } : {}),
    });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Hypothesis
// ---------------------------------------------------------------------------

export interface HypothesisStats {
  passing: number;
  failing: number;
  invalid: number;
}

/**
 * The `--hypothesis-show-statistics` terminal output, keyed by test node id
 * (`tests/test_fee.py::test_req_pay_014_p1`). Phases are summed.
 */
export function parseHypothesisStatistics(text: string): Map<string, HypothesisStats> {
  const out = new Map<string, HypothesisStats>();
  let current: HypothesisStats | null = null;
  for (const line of text.split(/\r?\n/)) {
    const head = line.match(/^(\S+::\S+?):\s*$/);
    if (head) {
      current = out.get(head[1]!) ?? { passing: 0, failing: 0, invalid: 0 };
      out.set(head[1]!, current);
      continue;
    }
    if (!current) continue;
    const m = line.match(/(\d+) passing examples?, (\d+) failing examples?, (\d+) invalid examples?/);
    if (m) {
      current.passing += Number(m[1]);
      current.failing += Number(m[2]);
      current.invalid += Number(m[3]);
    }
  }
  return out;
}

function hypothesisFalsifying(raw: string): string | null {
  // pytest prefixes the captured error lines with `E   `.
  const text = raw.replace(/^E {1,3}/gm, '');
  const at = text.indexOf('Falsifying example:');
  if (at === -1) return null;
  const rest = text.slice(at + 'Falsifying example:'.length);
  // `test_x(\n    amount=0,\n)` — up to the matching close paren.
  let depth = 0;
  let started = false;
  let end = -1;
  for (let i = 0; i < rest.length; i++) {
    const ch = rest[i];
    if (ch === '(') {
      depth++;
      started = true;
    } else if (ch === ')') {
      depth--;
      if (started && depth === 0) {
        end = i + 1;
        break;
      }
    } else if (ch === '\n' && !started && rest.slice(0, i).trim()) break;
  }
  const call = (end === -1 ? rest.split('\n')[0] ?? '' : rest.slice(0, end)).trim();
  return call.replace(/\s*\n\s*/g, ' ').replace(/,\s*\)$/, ')').replace(/\(\s+/, '(') || null;
}

/**
 * Hypothesis runs from pytest's JUnit XML (REQ-PEVID-001.A3). `statistics`
 * is the `--hypothesis-show-statistics` output; `seed` is the seed the run
 * was started with, used when the failure text names none.
 */
export function hypothesisRunsFromJunit(
  raw: string,
  options: { statistics?: string; seed?: string | null; origin?: string } = {},
): PropertyRunRecord[] {
  const stats = options.statistics ? parseHypothesisStatistics(options.statistics) : new Map<string, HypothesisStats>();
  const out: PropertyRunRecord[] = [];
  for (const c of junitCases(raw, options.origin ?? 'report')) {
    if (c.skipped) continue;
    const text = `${c.failureText}\n${c.systemOut}`;
    const statKey = [...stats.keys()].find((k) => k.endsWith(`::${c.name}`) || k.split('::').pop() === c.name);
    const st = statKey ? stats.get(statKey) : undefined;
    const counterexample = c.failed ? hypothesisFalsifying(text) : null;
    if (!st && !counterexample && !/hypothesis/i.test(text)) continue; // not a Hypothesis case
    const seed = text.match(/@seed\((\d+)\)/)?.[1] ?? text.match(/--hypothesis-seed=(\d+)/)?.[1] ?? options.seed ?? null;
    const blob = text.match(/@reproduce_failure\(([^)]*)\)/)?.[1] ?? null;
    out.push({
      test: c.name,
      ...(c.file ? { file: c.file } : c.classname ? { file: c.classname } : {}),
      framework: 'Hypothesis',
      tries: st ? st.passing + st.failing : null,
      discards: st ? st.invalid : null,
      seed,
      path: blob,
      failed: c.failed,
      counterexample,
      shrinks: null,
      ...(c.failed ? { error: c.failureText.trim().split('\n')[0] } : {}),
    });
  }
  return out;
}

// ---------------------------------------------------------------------------
// rapid (Go)
// ---------------------------------------------------------------------------

/** rapid runs from `go test -json` output (REQ-PEVID-001.A4). */
export function rapidRunsFromGoJson(raw: string): PropertyRunRecord[] {
  const output = new Map<string, string[]>();
  const action = new Map<string, string>();
  const pkgOf = new Map<string, string>();
  for (const line of raw.split(/\r?\n/)) {
    const t = line.trim();
    if (!t.startsWith('{')) continue;
    let ev: { Action?: string; Test?: string; Output?: string; Package?: string };
    try {
      ev = JSON.parse(t) as typeof ev;
    } catch {
      continue;
    }
    if (!ev.Test) continue;
    const top = ev.Test.split('/')[0]!;
    if (ev.Package) pkgOf.set(top, ev.Package);
    if (ev.Action === 'output' && ev.Output) output.set(top, [...(output.get(top) ?? []), ev.Output]);
    if ((ev.Action === 'pass' || ev.Action === 'fail') && ev.Test === top) action.set(top, ev.Action);
  }
  const out: PropertyRunRecord[] = [];
  for (const [test, lines] of output) {
    const text = lines.join('');
    if (!text.includes('[rapid]')) continue;
    const okTries = firstInt(text, /\[rapid\] OK, passed (\d+) tests?/);
    const failTries = firstInt(text, /\[rapid\] failed after (\d+) tests?/);
    const failed = action.get(test) === 'fail' || failTries !== null;
    const draws = [...text.matchAll(/\[rapid\] draw ([\w.$-]+): ([^\n]*)/g)].map((m) => `${m[1]}=${m[2]!.trim()}`);
    out.push({
      test,
      ...(pkgOf.has(test) ? { file: pkgOf.get(test)! } : {}),
      framework: 'rapid',
      tries: failed ? failTries : okTries,
      discards: null,
      seed: text.match(/-rapid\.seed=(\d+)/)?.[1] ?? null,
      failed,
      counterexample: failed && draws.length ? draws.join(', ') : null,
      shrinks: null,
      ...(failed ? { error: text.match(/\[rapid\] failed after \d+ tests?: ([^\n]*)/)?.[1]?.trim() ?? 'failed' } : {}),
    });
  }
  return out;
}
