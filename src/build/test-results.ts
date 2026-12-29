/**
 * Test results for the Maven and Gradle test tools (REQ-BUILD-017/018).
 *
 * After a test run, the JUnit XML reports the run wrote are read and summed:
 * Surefire and Failsafe (`target/surefire-reports`, `target/failsafe-reports`)
 * for Maven, `build/test-results/<task>/` for Gradle. Only files modified
 * after the run started are counted, so reports left by an earlier run never
 * inflate the numbers. Modules are covered because the whole folder is
 * searched for those report directories.
 */
import * as fs from 'fs';
import * as path from 'path';
import { parseJunitXmlReport } from '../verify/junit-xml';
import type { ProjectFiles } from '../verify/report-files';

/** A test filter: a class, Class#method, a package or a glob, comma- or plus-joined. */
const TEST_FILTER = /^[A-Za-z0-9_$.#*,+]+$/;

/** True for a test filter that is safe to pass to Maven or Gradle (REQ-BUILD-017). */
export function isTestFilter(v: unknown): v is string {
  return typeof v === 'string' && v.length > 0 && v.length <= 512 && TEST_FILTER.test(v) && !v.startsWith('-');
}

/** A module path inside the folder: relative, no `..`, no option-looking segment. */
export function isModulePath(v: unknown): v is string {
  if (typeof v !== 'string' || v.length === 0 || v.length > 256) return false;
  if (path.isAbsolute(v) || v.startsWith('-')) return false;
  return v.split(/[\\/:]/).every((seg) => seg === '' || (seg !== '..' && seg !== '.' && /^[A-Za-z0-9_.-]+$/.test(seg) && !seg.startsWith('-')));
}

export interface FailedTest {
  className: string;
  name: string;
  kind: 'failure' | 'error';
  message: string;
}

export interface TestRunSummary {
  exitCode: number;
  timedOut: boolean;
  tests: number;
  failures: number;
  errors: number;
  skipped: number;
  /** Report files counted. */
  reports: number;
  failed: FailedTest[];
  /** The last lines of the tool's output. */
  output: string;
}

const MAX_MESSAGE = 2_000;
const MAX_OUTPUT_LINES = 200;
const SKIP_DIRS = new Set(['node_modules', '.git', '.specship', '.gradle', '.idea', 'src']);

/** Report directories under `root` for this build tool, up to `maxDepth` levels down. */
export function findReportDirs(root: string, tool: 'maven' | 'gradle', maxDepth = 6): string[] {
  const out: string[] = [];
  const walk = (dir: string, depth: number): void => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (!e.isDirectory() || SKIP_DIRS.has(e.name)) continue;
      const full = path.join(dir, e.name);
      if (tool === 'maven' && (e.name === 'surefire-reports' || e.name === 'failsafe-reports') && path.basename(dir) === 'target') {
        out.push(full);
      } else if (tool === 'gradle' && e.name === 'test-results' && path.basename(dir) === 'build') {
        out.push(full);
      } else if (depth < maxDepth) {
        walk(full, depth + 1);
      }
    }
  };
  walk(root, 0);
  return out.sort();
}

function xmlFiles(dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string, depth: number): void => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const full = path.join(d, e.name);
      if (e.isDirectory() && depth < 3) walk(full, depth + 1);
      else if (e.isFile() && e.name.endsWith('.xml') && e.name.startsWith('TEST-')) out.push(full);
    }
  };
  walk(dir, 0);
  return out.sort();
}

const NO_FILES = { fileForClassname: () => null } as unknown as ProjectFiles;

/** The last `n` lines of a text. */
export function lastLines(text: string, n = MAX_OUTPUT_LINES): string {
  const lines = text.replace(/\s+$/, '').split(/\r?\n/);
  return lines.length <= n ? lines.join('\n') : [`[… ${lines.length - n} earlier lines cut]`, ...lines.slice(-n)].join('\n');
}

/**
 * Sum the JUnit XML reports under `root` written at or after `sinceMs`.
 * A report that cannot be parsed is skipped (a run interrupted mid-write).
 */
export function summarizeTestReports(
  root: string,
  tool: 'maven' | 'gradle',
  sinceMs: number,
  run: { exitCode: number; timedOut: boolean; output: string },
): TestRunSummary {
  const s: TestRunSummary = { exitCode: run.exitCode, timedOut: run.timedOut, tests: 0, failures: 0, errors: 0, skipped: 0, reports: 0, failed: [], output: lastLines(run.output) };
  // File systems with 1 s or 2 s mtime resolution: allow the run's start second.
  const since = sinceMs - 2_000;
  for (const dir of findReportDirs(root, tool)) {
    for (const file of xmlFiles(dir)) {
      let mtime: number;
      try {
        mtime = fs.statSync(file).mtimeMs;
      } catch {
        continue;
      }
      if (mtime < since) continue;
      let cases;
      try {
        cases = parseJunitXmlReport(fs.readFileSync(file, 'utf-8'), NO_FILES, file);
      } catch {
        continue;
      }
      s.reports++;
      for (const c of cases) {
        s.tests++;
        if (c.status === 'skipped') s.skipped++;
        if (c.status !== 'failed') continue;
        const kind = c.failureKind ?? 'failure';
        if (kind === 'error') s.errors++;
        else s.failures++;
        const dot = c.fullName.length > c.title.length ? c.fullName.length - c.title.length - 1 : -1;
        s.failed.push({
          className: dot > 0 ? c.fullName.slice(0, dot) : '',
          name: c.title,
          kind,
          message: (c.failureMessage ?? '').slice(0, MAX_MESSAGE),
        });
      }
    }
  }
  return s;
}
