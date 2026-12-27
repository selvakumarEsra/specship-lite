/**
 * Mutation report readers and bite (PEVID-DOC, REQ-PEVID-003).
 *
 * Bite is the share of the mutants planted in a property's target that the
 * property's test kills. SpecShip never runs a mutation tool on a developer's
 * machine; the full tier reads the report the stack's tool wrote:
 *
 *   StrykerJS  mutation-testing-elements JSON (mutmut converts to it too)
 *   PIT        `mutations.xml`
 *   gremlins   its JSON output
 */
import { findAll, childText, parseXml } from './xml';
import type { LineRange } from './coverage';

export type MutantStatus = 'killed' | 'survived' | 'no-coverage' | 'pending' | 'excluded';

export interface Mutant {
  /** As the tool reports it (project-relative, or a package path for PIT / gremlins). */
  file: string;
  line: number;
  mutator: string;
  /** The code the mutant put in, when the tool says. */
  replacement?: string;
  /** The code the mutant replaced, when the tool says. */
  original?: string;
  /** The tool's description, when it gives one (PIT). */
  description?: string;
  /** The tool's own status word. */
  toolStatus: string;
  status: MutantStatus;
  /** Names of the tests that killed it ([] = the tool did not say). */
  killedBy: string[];
}

function norm(p: string): string {
  return p.replace(/\\/g, '/').replace(/^\.\//, '');
}

const STRYKER_STATUS: Record<string, MutantStatus> = {
  Killed: 'killed',
  Timeout: 'killed',
  Survived: 'survived',
  NoCoverage: 'no-coverage',
  Pending: 'pending',
  CompileError: 'excluded',
  RuntimeError: 'excluded',
  Ignored: 'excluded',
};

interface StrykerLocation {
  start?: { line?: number; column?: number };
  end?: { line?: number; column?: number };
}

/** The text a location spans in `source` (1-based lines and columns). */
function spanText(source: string | undefined, loc: StrykerLocation | undefined): string | undefined {
  if (!source || !loc?.start?.line || !loc.end?.line) return undefined;
  const lines = source.split('\n');
  const sl = loc.start.line - 1;
  const el = loc.end.line - 1;
  const sc = (loc.start.column ?? 1) - 1;
  const ec = (loc.end.column ?? 1) - 1;
  if (sl === el) return lines[sl]?.slice(sc, ec);
  return [lines[sl]?.slice(sc), ...lines.slice(sl + 1, el), lines[el]?.slice(0, ec)].join('\n');
}

/** StrykerJS / mutation-testing-elements JSON (REQ-PEVID-003.A1). */
export function parseStrykerReport(raw: string): Mutant[] {
  const data = JSON.parse(raw) as {
    files?: Record<string, { source?: string; mutants?: Array<Record<string, unknown>> }>;
    testFiles?: Record<string, { tests?: Array<{ id?: string; name?: string }> }>;
  };
  if (!data || typeof data.files !== 'object') throw new Error('not a mutation-testing-elements report (no files)');
  const testNames = new Map<string, string>();
  for (const tf of Object.values(data.testFiles ?? {})) {
    for (const t of tf.tests ?? []) if (t.id) testNames.set(String(t.id), t.name ?? String(t.id));
  }
  const out: Mutant[] = [];
  for (const [file, f] of Object.entries(data.files ?? {})) {
    for (const m of f.mutants ?? []) {
      const loc = m.location as StrykerLocation | undefined;
      const toolStatus = String(m.status ?? '');
      const original = spanText(f.source, loc);
      out.push({
        file: norm(file),
        line: Number(loc?.start?.line ?? 0),
        mutator: String(m.mutatorName ?? 'unknown'),
        ...(typeof m.replacement === 'string' ? { replacement: m.replacement } : {}),
        ...(original !== undefined ? { original } : {}),
        ...(typeof m.description === 'string' ? { description: m.description } : {}),
        toolStatus,
        status: STRYKER_STATUS[toolStatus] ?? 'excluded',
        killedBy: Array.isArray(m.killedBy) ? (m.killedBy as unknown[]).map((id) => testNames.get(String(id)) ?? String(id)) : [],
      });
    }
  }
  return out;
}

const PIT_STATUS: Record<string, MutantStatus> = {
  KILLED: 'killed',
  TIMED_OUT: 'killed',
  MEMORY_ERROR: 'killed',
  SURVIVED: 'survived',
  NO_COVERAGE: 'no-coverage',
  NOT_STARTED: 'pending',
  STARTED: 'pending',
  NON_VIABLE: 'excluded',
  RUN_ERROR: 'excluded',
};

/** PIT `mutations.xml` (REQ-PEVID-003.A1). File is `<package path>/<sourceFile>`. */
export function parsePitXml(raw: string): Mutant[] {
  const root = parseXml(raw, 'mutations.xml');
  if (root.name !== 'mutations') throw new Error('not a PIT mutations.xml report');
  return findAll(root, 'mutation').map((m) => {
    const cls = childText(m, 'mutatedClass');
    const pkg = cls.includes('.') ? cls.slice(0, cls.lastIndexOf('.')).replace(/\./g, '/') : '';
    const source = childText(m, 'sourceFile');
    const killers = [childText(m, 'killingTest'), childText(m, 'killingTests')]
      .flatMap((s) => s.split('|'))
      .map((s) => s.trim())
      .filter(Boolean);
    const toolStatus = m.attrs.status ?? '';
    const mutator = childText(m, 'mutator');
    const description = childText(m, 'description');
    return {
      file: pkg ? `${pkg}/${source}` : source,
      line: Number(childText(m, 'lineNumber') || 0),
      mutator: mutator.split('.').pop() ?? mutator,
      ...(description ? { description } : {}),
      toolStatus,
      status: PIT_STATUS[toolStatus] ?? 'excluded',
      killedBy: killers,
    };
  });
}

const GREMLINS_STATUS: Record<string, MutantStatus> = {
  KILLED: 'killed',
  'TIMED OUT': 'killed',
  LIVED: 'survived',
  'NOT COVERED': 'no-coverage',
  RUNNABLE: 'pending',
  SKIPPED: 'pending',
  'NOT VIABLE': 'excluded',
};

/** gremlins JSON output (REQ-PEVID-003.A1). It names no killing test. */
export function parseGremlinsReport(raw: string): Mutant[] {
  const data = JSON.parse(raw) as { go_module?: string; files?: Array<{ file_name?: string; mutations?: Array<Record<string, unknown>> }> };
  if (!data || !Array.isArray(data.files)) throw new Error('not a gremlins report (no files)');
  const out: Mutant[] = [];
  for (const f of data.files) {
    for (const m of f.mutations ?? []) {
      const toolStatus = String(m.status ?? '');
      out.push({
        file: norm(f.file_name ?? ''),
        line: Number(m.line ?? 0),
        mutator: String(m.type ?? 'unknown'),
        toolStatus,
        status: GREMLINS_STATUS[toolStatus] ?? 'excluded',
        killedBy: [],
      });
    }
  }
  return out;
}

/** Pick the reader from the content. */
export function parseMutationReportAny(raw: string): Mutant[] {
  const t = raw.replace(/^﻿/, '').trimStart();
  if (t.startsWith('<')) return parsePitXml(t);
  const data = JSON.parse(t) as Record<string, unknown>;
  if (Array.isArray(data.files)) return parseGremlinsReport(t);
  return parseStrykerReport(t);
}

function sameFile(reported: string, relPath: string): boolean {
  const a = norm(reported);
  const b = norm(relPath);
  return a === b || b.endsWith(`/${a}`) || a.endsWith(`/${b}`);
}

export interface Bite {
  /** killed / reached; null when no mutant in the target was reached. */
  bite: number | null;
  killed: number;
  survived: number;
  /** Mutants the tool never started (time limit) — left to the nightly run. */
  partial: number;
  survivors: Mutant[];
}

/**
 * Bite of one property (REQ-PEVID-003.A2 / A3). `isPropertyTest` says whether
 * a killing test's name belongs to the property. A killed mutant with no
 * killer named is read as killed by the property's own isolated run.
 */
export function computeBite(
  mutants: readonly Mutant[],
  relPath: string,
  range: LineRange,
  isPropertyTest: (testName: string) => boolean,
): Bite {
  const inTarget = mutants.filter(
    (m) => m.status !== 'excluded' && m.line >= range.start && m.line <= range.end && sameFile(m.file, relPath),
  );
  let killed = 0;
  let partial = 0;
  const survivors: Mutant[] = [];
  for (const m of inTarget) {
    if (m.status === 'pending') partial++;
    else if (m.status === 'killed' && (m.killedBy.length === 0 || m.killedBy.some(isPropertyTest))) killed++;
    else survivors.push(m);
  }
  const reached = killed + survivors.length;
  return { bite: reached ? killed / reached : null, killed, survived: survivors.length, partial, survivors };
}
