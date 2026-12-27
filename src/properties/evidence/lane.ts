/**
 * Shared shapes for the property lanes (PEVID-DOC, REQ-PEVID-005).
 *
 * A lane runs each property's test alone with the tier's budget and coverage
 * on, and hands back the run record, the test outcome and the coverage report
 * for that run. Scoring happens in tier.ts, the same for every stack.
 */
import * as fs from 'fs';
import * as path from 'path';
import { spawnSync } from 'child_process';
import type { PropertyFramework } from '../catalog';
import { isTestPath } from '../code-view';
import { propertyTestName } from '../plan';
import type { CoverageReport } from './coverage';
import { testMatchesProperty, type PropertyRunRecord } from './runs';

export interface LaneProperty {
  id: string;
  requirementId: string;
  framework: PropertyFramework;
  /** Project-relative target file. */
  targetFile: string;
  /** Project-relative test file that holds the property's test (null: none found). */
  testFile: string | null;
  /** The name to filter the run to: the property id when the test names it, else the planned test name. */
  testFilter: string;
  bounds: number[];
}

export interface LaneOutcome {
  propertyId: string;
  record: PropertyRunRecord | null;
  testFailure?: string;
  unrunReason?: string;
  coverage?: CoverageReport;
  coverageError?: string;
  durationMs: number;
}

export interface EvidenceExecResult {
  code: number | null;
  stdout: string;
  stderr: string;
  notFound: boolean;
  timedOut: boolean;
}

export type EvidenceExec = (
  argv: string[],
  cwd: string,
  opts?: { timeoutMs?: number; env?: Record<string, string> },
) => EvidenceExecResult;

export const defaultEvidenceExec: EvidenceExec = (argv, cwd, opts = {}) => {
  const r = spawnSync(argv[0]!, argv.slice(1), {
    cwd,
    encoding: 'utf-8',
    maxBuffer: 256 * 1024 * 1024,
    shell: process.platform === 'win32',
    windowsHide: true,
    env: { ...process.env, ...(opts.env ?? {}) },
    ...(opts.timeoutMs !== undefined ? { timeout: Math.max(1, opts.timeoutMs), killSignal: 'SIGKILL' as const } : {}),
  });
  const err = r.error as NodeJS.ErrnoException | undefined;
  return {
    code: err ? null : r.status,
    stdout: r.stdout ?? '',
    stderr: r.stderr ?? '',
    notFound: err?.code === 'ENOENT',
    timedOut: err?.code === 'ETIMEDOUT' || (r.signal === 'SIGKILL' && opts.timeoutMs !== undefined),
  };
};

export interface LaneOptions {
  projectRoot: string;
  /** Scratch directory for generated files and reports (inside the project). */
  workDir: string;
  tries: number;
  seed: number;
  /** Epoch ms after which no further property is started; null = no limit. */
  deadline: number | null;
  exec: EvidenceExec;
}

/** Remaining time before the deadline, or undefined for no limit. */
export function remainingMs(deadline: number | null): number | undefined {
  return deadline === null ? undefined : Math.max(0, deadline - Date.now());
}

const SKIP_DIRS = new Set(['node_modules', '.git', '.specship', 'dist', 'build', 'target', 'vendor', '.venv', 'venv', '__pycache__', 'coverage', '.stryker-tmp']);

const FRAMEWORK_EXT: Record<PropertyFramework, RegExp> = {
  'fast-check': /\.[cm]?[jt]sx?$/,
  jqwik: /\.(java|kt)$/,
  Hypothesis: /\.py$/,
  rapid: /\.go$/,
  unknown: /$^/,
};

/** Every test file under the project root (skipping build and dependency dirs). */
export function listTestFiles(projectRoot: string, limit = 20_000): string[] {
  const out: string[] = [];
  const walk = (dir: string): void => {
    if (out.length >= limit) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (e.isDirectory()) {
        if (!SKIP_DIRS.has(e.name)) walk(path.join(dir, e.name));
      } else if (e.isFile()) {
        const rel = path.relative(projectRoot, path.join(dir, e.name)).replace(/\\/g, '/');
        if (isTestPath(rel)) out.push(rel);
      }
    }
  };
  walk(projectRoot);
  return out;
}

/**
 * The test file and filter for a property: the first test file in the
 * framework's language whose text names the property id, else its planned test name.
 */
export function findPropertyTest(
  projectRoot: string,
  propertyId: string,
  framework: PropertyFramework,
  testFiles: string[],
): { testFile: string | null; testFilter: string } {
  const planned = propertyTestName(propertyId, framework);
  const ext = FRAMEWORK_EXT[framework];
  let byName: string | null = null;
  for (const rel of testFiles) {
    if (!ext.test(rel)) continue;
    let text: string;
    try {
      text = fs.readFileSync(path.join(projectRoot, rel), 'utf-8');
    } catch {
      continue;
    }
    if (testMatchesProperty(text, propertyId, framework) && text.toLowerCase().includes(propertyId.toLowerCase())) {
      return { testFile: rel, testFilter: propertyId };
    }
    if (!byName && text.includes(planned)) byName = rel;
  }
  return { testFile: byName, testFilter: planned };
}

/**
 * One record per property: the records whose test is tied to it, merged. A
 * failed run wins; tries and discards add up; boundaries produced in any run count.
 */
export function recordForProperty(records: PropertyRunRecord[], propertyId: string, framework: PropertyFramework): PropertyRunRecord | null {
  const mine = records.filter((r) => testMatchesProperty(r.test, propertyId, framework));
  if (mine.length === 0) return null;
  const failed = mine.find((r) => r.failed);
  if (failed) return failed;
  const sum = (k: 'tries' | 'discards'): number | null =>
    mine.every((r) => r[k] !== null) ? mine.reduce((a, r) => a + (r[k] ?? 0), 0) : null;
  const withBounds = mine.filter((r) => r.boundaries);
  const merged: PropertyRunRecord = { ...mine[0]!, tries: sum('tries'), discards: sum('discards') };
  if (withBounds.length) {
    const declared = withBounds[0]!.boundaries!.declared;
    merged.boundaries = { declared, produced: declared.filter((b) => withBounds.some((r) => r.boundaries!.produced.includes(b))) };
  }
  return merged;
}

export function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
